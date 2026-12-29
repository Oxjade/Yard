"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { flushSync } from "react-dom"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { CircleNotchIcon as Loader2, PackageIcon as Package } from "@phosphor-icons/react"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import { duration, ease } from "@/lib/motion"
import { AuthPanel } from "@/components/market/account/auth-panel"
import { AuthForm } from "@/components/market/auth-prompt"
import { FunnelStepMark } from "@/components/funnel/report-funnel"
import { useCheckoutFunnel } from "./funnel"
import { bagCount } from "@/components/market/bag-count"
import { Price, PriceCurrencyContext } from "@/components/market/price"
import { Button } from "@/components/ui/button"
import { type CountryCode, type CurrencyCode } from "@/config/markets"
import { useAsyncAction } from "@/hooks/use-async-action"
import { useShippingQuote } from "@/components/market/delivery/use-shipping-quote"
import { priceCart } from "@/lib/cart"
import { img } from "@/lib/data/media"
import { productById } from "@/lib/data/products"
import { useCart } from "@/lib/stores/cart"
import { CheckoutError, useOrders } from "@/lib/stores/orders"
import { useSession } from "@/lib/stores/session"
import { WarningCircleIcon } from "@phosphor-icons/react"
import { toast } from "sonner"
import { Notice } from "./fields"
import { mainFigure, OrderSummaryAside, OrderSummaryDisclosure, type CheckoutTotals } from "./order-summary"
import { lineDiscounts } from "./promo-state"
import { usePromoCodes } from "./use-promo-codes"
import {
  brandGapMessage,
  chargeCurrencyFor,
  cityLine,
  countryRules,
  coordsOf,
  isChargeCurrency,
  parsePhone,
  paymentSummary,
  paymentMethodsFor,
  validateAddress,
  validateContact,
  validatePayment,
  withoutCoords,
  type AddressDraft,
  type ContactDraft,
  type FieldErrors,
  type PaymentDraft,
  type PaymentMethod,
} from "./rules"
import { useCheckoutOptions } from "./payment-options"
import { deliveryCountryFor } from "@/lib/delivery-area"
import { CheckoutSkeleton } from "./skeletons"
import { clearCheckoutDraft, keepCheckoutDraftForRetry, readCheckoutDraft, writeCheckoutDraft } from "./draft"
import { checkoutSteps, StepIndicator } from "./step-indicator"
import { AddressStep, ContactStep, PaymentStep, ReviewStep, ShippingStep } from "./steps"
import { type ShippingChoice } from "./shipping"
import { useStoresReady } from "./use-stores-ready"

const REVIEW = checkoutSteps.length - 1

/**
 * Checkout gate: waits for the persisted stores, sends an empty bag back to /bag and shows
 * guests the family's full-page sign-in before the flow starts. (The bag and the drawer
 * already gate their Checkout through requireAuth; this covers arriving here directly.)
 */
export function CheckoutFlow() {
  const ready = useStoresReady()
  const router = useRouter()
  const lines = useCart((s) => s.lines)
  const clear = useCart((s) => s.clear)
  const user = useSession((s) => s.user)
  const [placed, setPlaced] = useState(false)
  /** Set while the browser leaves for the payment provider's page. */
  const [paying, setPaying] = useState(false)
  const placedRef = useRef(false)
  // Counted like the bag and the header: a saved line whose piece has left the catalogue isn't
  // listed anywhere, so a bag holding only those is empty and goes back to /bag too.
  const empty = ready && bagCount(lines) === 0

  useEffect(() => {
    if (empty && !placedRef.current) router.replace("/bag")
  }, [empty, router])

  // Cache Components keeps this route mounted (hidden in an Activity) after the shopper
  // moves on to the confirmation. Hiding runs effect cleanups, so the "placed" state is
  // reset there: Back lands on an empty bag (and goes to /bag), and a second checkout in
  // the same tab starts a fresh attempt with a new idempotency key.
  useEffect(
    () => () => {
      placedRef.current = false
      setPlaced(false)
      setPaying(false)
    },
    [],
  )

  function onPlaced(groupId: string, authorizationUrl: string | null) {
    if (authorizationUrl) {
      // Not paid yet: the form stays filled in case the payment fails or is cancelled. The
      // confirmation clears it once the payment provider confirms the payment.
      if (user) keepCheckoutDraftForRetry(user.email, groupId)
      placedRef.current = true
      setPlaced(true)
      setPaying(true)
      window.location.assign(authorizationUrl)
      return
    }
    clearCheckoutDraft()
    placedRef.current = true
    // Settle this page (placed, bag emptied) in one commit before navigating, so nothing
    // here updates while the confirmation route renders in the navigation's transition.
    flushSync(() => {
      setPlaced(true)
      clear()
    })
    router.push(`/checkout/confirmation?group=${encodeURIComponent(groupId)}`)
  }

  if (ready && !empty && !user && !placed) {
    const first = lines.map((l) => productById.get(l.productId)).find((p) => p !== undefined)
    return (
      <AuthPanel
        eyebrow="Checkout"
        title="Sign in to check out"
        body="One account keeps the orders from every brand in this cart, and their tracking, in one place. Your cart stays as it is."
        image={first ? first.images[0] : img("objects/bags/2")}
        caption={first ? `In your cart: ${first.name}` : undefined}
      >
        {/* Signing in here keeps the shopper on /checkout: the steps appear in place. */}
        <FunnelStepMark flow="checkout" name="sign_in" />
        <AuthForm />
      </AuthPanel>
    )
  }

  if (ready && !empty && user && !placed) return <CheckoutSteps userName={user.name} userEmail={user.email} onPlaced={onPlaced} />

  if (!placed) return <CheckoutSkeleton withTitle />

  return (
    <>
      <CheckoutTitle />
      <div role="status" className="mt-10 flex items-center gap-3 rounded-lg border border-line-soft bg-card px-5 py-6 text-sm text-ink-2">
        <Loader2 className="size-4 animate-spin text-violet" aria-hidden />
        {paying ? "Taking you to secure payment…" : "Order placed. Opening your confirmation."}
      </div>
    </>
  )
}

function CheckoutTitle() {
  return <h1 className="font-display text-display-lg text-ink">Checkout</h1>
}

const slide = {
  enter: (dir: number) => ({ opacity: 0, x: dir * 28 }),
  center: { opacity: 1, x: 0 },
  exit: (dir: number) => ({ opacity: 0, x: dir * -28 }),
}

const nextLabel = ["Continue to delivery", "Continue to shipping", "Continue to payment", "Review order"]

function CheckoutSteps({ userName, userEmail, onPlaced }: { userName: string; userEmail: string; onPlaced: (groupId: string, authorizationUrl: string | null) => void }) {
  const lines = useCart((s) => s.lines)
  const displayCurrency = useSession((s) => s.currency)
  const shopperCountry = useSession((s) => s.shipTo)
  const shipToCity = useSession((s) => s.shipToCity)
  const setShipTo = useSession((s) => s.setShipTo)
  const placeCheckout = useOrders((s) => s.placeCheckout)
  const removeLine = useCart((s) => s.remove)
  const syncCart = useCart((s) => s.syncFromServer)
  const reduceMotion = useReducedMotion()
  const { mode: paymentsMode, provider: payProvider, providerName, currencies: chargeable, charges, deliveryCountries, ready: optionsReady } = useCheckoutOptions()
  // Checkout delivers only inside Yard's delivery area (GET /api/checkout/options
  // `deliveryCountries`, Nigeria alone for now): the shopper's own country when it's in the area,
  // else the first one. Their market and currency for the rest of the site stay as they were.
  const country = deliveryCountryFor(shopperCountry, deliveryCountries)
  // No payment provider yet (YARD_PAYMENTS=off): everything up to Review works and is saved, but
  // Place order stays off; the server refuses with the same words if it's reached anyway.
  const paymentsClosed = paymentsMode === "off"
  // The checkout charges only in a currency this deployment's Paystack account takes (the server's
  // list; NGN alone on a live Nigerian account). Browsing in another (GBP, or GHS/USD where the
  // account doesn't take them), the checkout shows the one it will charge in, so every price here
  // is what's paid. That currency stays local to the checkout (Price reads it from
  // PriceCurrencyContext): the shopper's saved choice, and whether they made one, are left as they
  // were for the rest of the site.
  const currency = chargeCurrencyFor(displayCurrency, country, chargeable)
  const switchedFrom = currency === displayCurrency ? null : displayCurrency

  // The draft survives a reload in this tab (sessionStorage). Card details are never asked for
  // here: the shopper types them on Paystack's page.
  const [saved] = useState(() => readCheckoutDraft(userEmail))
  const [contact, setContact] = useState<ContactDraft>(() => saved?.contact ?? { name: userName, email: userEmail, phone: "" })
  const [address, setAddress] = useState<AddressDraft>(() => saved?.address ?? { line1: "", line2: "", city: "", region: "", postcode: "", landmark: "" })
  const [shipping, setShipping] = useState<Record<string, ShippingChoice>>(() => saved?.shipping ?? {})
  const [payment, setPayment] = useState<PaymentDraft>(() => ({ method: saved?.payment?.method ?? "card" }))
  const [step, setStep] = useState(() => resumeStep(saved, country, currency))
  const [dir, setDir] = useState(1)
  const [furthest, setFurthest] = useState(() => saved?.furthest ?? 0)
  const [reviewing, setReviewing] = useState(false)
  const [navigated, setNavigated] = useState(false)
  const [attempted, setAttempted] = useState<Record<number, boolean>>({})
  /** Fields left with a value in them: checked on blur, before the shopper presses Continue. */
  const [touched, setTouched] = useState<Record<string, boolean>>({})
  /**
   * One key per checkout attempt, kept in the draft: a repeated submit, or a retry after a reload
   * when the first answer was lost, returns the same server group (§6.5).
   */
  const [attemptKey, setAttemptKey] = useState<string | null>(() => saved?.idempotencyKey ?? null)
  const topRef = useRef<HTMLDivElement>(null)
  const [placeError, setPlaceError] = useState<string | null>(null)
  // A different charge currency is a different checkout (the server hashes it): once the options
  // have loaded, a change of currency starts a fresh attempt key, as a change of method does.
  const keyCurrencyRef = useRef<CurrencyCode | null>(null)
  useEffect(() => {
    if (!optionsReady) return
    if (keyCurrencyRef.current && keyCurrencyRef.current !== currency) setAttemptKey(null)
    keyCurrencyRef.current = currency
  }, [optionsReady, currency])

  // The delivery city: the address's once the shopper has given it, else the one chosen on a
  // product page (it decides store pickup). The quote follows it.
  const quoteCity = step >= 2 && address.city.trim() ? address.city.trim().slice(0, 60) : shipToCity
  // From the delivery step on, the full address goes with the quote: brands that ship with a live
  // courier are priced for it (docs/SHIPPING.md). Sent exactly as Place order sends it, so the
  // price held for this address is the one charged.
  const contactOk = Object.keys(validateContact(contact, country)).length === 0
  const addressOk = Object.keys(validateAddress(address, country)).length === 0
  const quotePhone = parsePhone(contact.phone, country) ?? contact.phone.trim()
  const quoteAddress = useMemo(
    () =>
      step >= 2 && contactOk && addressOk && quotePhone.length >= 6
        ? { name: contact.name.trim(), phone: quotePhone, line1: [address.line1.trim(), address.line2.trim()].filter(Boolean).join(", "), city: cityLine(address.city, address.region), ...(address.postcode.trim() ? { postcode: address.postcode.trim().toUpperCase() } : {}), ...(address.lat !== undefined && address.lng !== undefined ? { lat: address.lat, lng: address.lng } : {}) }
        : null,
    [step, contactOk, addressOk, quotePhone, contact.name, address.line1, address.line2, address.city, address.region, address.postcode, address.lat, address.lng],
  )
  const quote = useShippingQuote(lines, country, quoteCity, currency, { address: quoteAddress })
  const methodFor = (brandId: string): ShippingChoice => shipping[brandId] ?? "standard"
  // Codes are part of what the attempt key stands for (the server hashes them): others, a fresh key.
  const promo = usePromoCodes({
    lines,
    currency,
    saved: saved?.promo,
    onCodesChange: (byPerson) => {
      setAttemptKey(null)
      // A refusal about the code they just replaced or took off no longer applies.
      if (byPerson) setPlaceError(null)
    },
  })
  const discounts = useMemo(() => (promo.pending ? {} : lineDiscounts(promo.applied)), [promo.pending, promo.applied])
  const bag = useMemo(() => priceCart(lines, country, currency, quote.quotes, (b) => shipping[b], charges, discounts), [lines, country, currency, quote.quotes, shipping, charges, discounts])
  const totals: CheckoutTotals = { subtotal: bag.subtotal, discount: bag.discount, beforeShipping: bag.totalBeforeShipping, shipping: bag.shipping, serviceFee: bag.serviceFee, vat: bag.vat, vatRateBps: bag.vatRateBps, vatConfiguredBps: bag.vatConfiguredBps, total: promo.pending ? null : bag.total, count: bagCount(lines) }
  const quoteFailed = !quote.isLoading && !!quote.error && !quote.quotes
  const shippingBlock = bag.notForSaleBlock
    ? bag.notForSaleBlock
    : quote.isLoading && !quote.quotes
    ? "Shipping is still being calculated."
    : quoteFailed
      ? "Couldn't calculate shipping. Retry to continue."
      : bag.outsideDelivery
        ? (bag.groups.find((g) => g.outsideDelivery)?.reason ?? `${bag.outsideDelivery}.`)
      : bag.blocked.length
        ? bag.blocked[0].quote?.courierAtCheckout
          ? `${bag.blocked[0].brand.name} ships by courier. ${bag.blocked[0].reason ?? "Its courier price isn't ready yet."}`
          : brandGapMessage(bag.blocked[0].brand.name, country, deliveryCountries)
        : bag.shipping === null
          ? "Shipping isn't ready for every brand yet."
          : null
  // Placing the order waits for what the codes take off: its total is what the shopper agrees to.
  const placeBlock = shippingBlock ?? (promo.pending && promo.failure ? "Your promo code couldn't be checked. Try again, or remove it." : promo.pending || promo.applying ? "Your promo code is being checked." : null)

  const methods = paymentMethodsFor(country, currency, payProvider)
  const method: PaymentMethod = methods.includes(payment.method) ? payment.method : methods[0]

  const stepErrors: FieldErrors[] = [validateContact(contact, country), validateAddress(address, country), {}, validatePayment({ method }, methods), {}]
  const isValid = (i: number) => Object.keys(stepErrors[i]).length === 0
  const shownErrors = attempted[step] ? stepErrors[step] : Object.fromEntries(Object.entries(stepErrors[step]).filter(([id]) => touched[id]))

  // The review shows what the server will charge for: reload the bag from the server cart first
  // (another device or an account merge may have changed it since the checkout opened), then ask
  // once more what the promo codes take off it.
  const recheckPromos = promo.recheck
  useEffect(() => {
    if (step === REVIEW) void syncCart().then(recheckPromos)
  }, [step, syncCart, recheckPromos])

  const doneRef = useRef(false)
  useEffect(() => {
    if (doneRef.current) return
    writeCheckoutDraft({ owner: userEmail, step, furthest, contact, address, shipping, payment: { method: payment.method }, promo: promo.applied.length ? { applied: promo.applied, pricedFor: promo.pricedFor } : undefined, idempotencyKey: attemptKey ?? undefined })
  }, [userEmail, step, furthest, contact, address, shipping, payment, promo.applied, promo.pricedFor, attemptKey])

  function onFieldBlur(e: React.FocusEvent<HTMLFormElement>) {
    const t = e.target
    if (t instanceof HTMLInputElement && t.id && t.value.trim() && !touched[t.id]) setTouched((x) => ({ ...x, [t.id]: true }))
  }

  useEffect(() => {
    if (!navigated) return
    const top = topRef.current?.getBoundingClientRect().top ?? 0
    if (top < 80) window.scrollTo({ top: window.scrollY + top - 112, behavior: reduceMotion ? "auto" : "smooth" })
  }, [step, navigated, reduceMotion])

  function goTo(next: number) {
    setDir(next > step ? 1 : -1)
    setStep(next)
    setFurthest((f) => Math.max(f, next))
    setNavigated(true)
  }

  function focusFirstError(errors: FieldErrors) {
    const first = Object.keys(errors)[0]
    if (first) window.requestAnimationFrame(() => document.getElementById(first)?.focus())
  }

  function showErrors(i: number) {
    setAttempted((a) => ({ ...a, [i]: true }))
  }

  function continueFrom(i: number) {
    // Shipping: every brand needs an option before the shopper moves on (the button says why not).
    if (i === 2 && shippingBlock) return
    if (!isValid(i)) {
      showErrors(i)
      focusFirstError(stepErrors[i])
      return
    }
    if (reviewing) {
      const firstInvalid = stepErrors.findIndex((e, n) => n < REVIEW && Object.keys(e).length > 0)
      if (firstInvalid !== -1) {
        showErrors(firstInvalid)
        goTo(firstInvalid)
        return
      }
      setReviewing(false)
      goTo(REVIEW)
      return
    }
    goTo(i + 1)
  }

  function edit(i: number) {
    setReviewing(true)
    goTo(i)
  }

  const canJump = (i: number) => i < step || (i <= furthest && stepErrors.slice(0, i).every((e) => Object.keys(e).length === 0))

  function changeCountry(c: CountryCode) {
    if (c === country) return
    setShipTo(c)
    // Coordinates were taken in the old country: they go too.
    setAddress((a) => ({ ...withoutCoords(a), region: "", postcode: "" }))
  }

  function changeMethod(m: PaymentMethod) {
    // Paystack's page is fixed to the method chosen when it was first opened (a retry with the same
    // idempotency key returns that page). Another method gets a fresh key: the server then starts a
    // new checkout and replaces the earlier unpaid one, so only one is ever live.
    if (m !== method) setAttemptKey(null)
    setPayment({ method: m })
  }

  // The server registers the orders unpaid and returns Paystack's page (or, with payments not
  // connected, nothing to pay on); the local orders take its ids. The in-flight guard blocks a second submit while this runs, and the idempotency
  // key makes any repeat (here or after a reload) return the same checkout group.
  const submit = useAsyncAction(
    () => {
      const key = attemptKey ?? globalThis.crypto?.randomUUID?.() ?? `ck_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
      if (!attemptKey) setAttemptKey(key)
      setPlaceError(null)
      const phone = parsePhone(contact.phone, country) ?? contact.phone.trim()
      return placeCheckout({
        idempotencyKey: key,
        lines,
        currency,
        shipTo: country,
        shipToCity: quoteCity,
        contact: { name: contact.name.trim(), email: contact.email.trim(), phone },
        address: {
          line1: [address.line1.trim(), address.line2.trim()].filter(Boolean).join(", "),
          city: cityLine(address.city, address.region),
          postcode: address.postcode.trim().toUpperCase() || undefined,
          country,
          // Asked for only where couriers rely on landmarks (countryRules): kept on the order.
          landmark: (countryRules[country].landmark && address.landmark.trim()) || undefined,
          ...coordsOf(address),
        },
        shipping: Object.fromEntries(bag.groups.map((g) => [g.brand.id, g.option ? (g.option.key ?? g.option.service) : methodFor(g.brand.id)])),
        quotes: quote.quotes ?? {},
        charges,
        promo: { codes: promo.codes, discounts },
        paymentMethod: method,
        payment: { label: paymentSummary(method, country), holder: contact.name.trim() },
      })
    },
    {
      errorToast: false,
      onError: (e) => {
        const message = e instanceof CheckoutError ? e.message : "Your order wasn't placed. Nothing was charged. Try again."
        setPlaceError(message)
        // The server's cart differs from this bag, or a promo code can't be used any more: reload the
        // bag, then the delivery quote and the codes for it, so the next Place order sends the total
        // the server will charge.
        if (e instanceof CheckoutError && e.kind === "changed") {
          void syncCart().then(() => {
            // Nothing left to pay for (an earlier payment just went through): this page goes to the cart, so the reason goes along.
            if (bagCount(useCart.getState().lines) === 0) toast(message)
            quote.retry()
            promo.recheck()
          })
        }
        if (e instanceof CheckoutError && e.kind === "signin") {
          toast.error(message)
          useSession.setState({ authPrompt: { intent: "checkout" } })
        }
      },
      onSuccess: ({ groupId, authorizationUrl }) => {
        doneRef.current = true
        onPlaced(groupId, authorizationUrl)
      },
    },
  )
  const submitting = submit.pending
  // Where shoppers reach, and the quote and Place order errors they hit (Control Center's monthly CSV).
  useCheckoutFunnel({ step: checkoutSteps[step].id, quoteLoading: quote.isLoading, quoteFailed, placeError })

  function placeOrder() {
    if (submitting || placeBlock || !optionsReady || paymentsClosed) return
    const firstInvalid = stepErrors.findIndex((e) => Object.keys(e).length > 0)
    if (firstInvalid !== -1) {
      showErrors(firstInvalid)
      setReviewing(true)
      goTo(firstInvalid)
      return
    }
    void submit.run()
  }

  const current = checkoutSteps[step]
  const summaryProps = { groups: bag.groups, totals, currency, shipTo: country, methodFor, quote, promo }

  return (
    <PriceCurrencyContext.Provider value={currency}>
    {/* The summary starts level with the title, so its height cap (viewport minus the
        header) keeps the total on screen before and after it sticks. */}
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_400px] lg:items-start xl:gap-16">
      <div className="min-w-0">
        <CheckoutTitle />
        <div ref={topRef} className="mt-8 md:mt-10">
          <StepIndicator current={step} canJump={canJump} onJump={goTo} />
        </div>
        {switchedFrom && optionsReady ? (
          <Notice className="mt-6">
            {isChargeCurrency(switchedFrom)
              ? `Payments here are taken in ${listCurrencies(chargeable)} for now, so you'll be charged in ${currency}. Every price in this checkout is shown in ${currency}.`
              : `${providerName} can't charge in ${switchedFrom}, so you'll be charged in ${currency}. Every price in this checkout is shown in ${currency}.`}
          </Notice>
        ) : null}
        <div className="mt-6 lg:hidden">
          <OrderSummaryDisclosure {...summaryProps} />
        </div>

        <div className="relative mt-8 md:mt-10">
          <AnimatePresence mode="wait" initial={false} custom={dir}>
            <motion.div
              key={step}
              custom={dir}
              variants={slide}
              initial="enter"
              animate="center"
              exit="exit"
              transition={{ duration: duration.page, ease: ease.out }}
            >
              <form
                noValidate
                aria-labelledby={`step-title-${step}`}
                onBlur={onFieldBlur}
                onSubmit={(e) => {
                  e.preventDefault()
                  if (step === REVIEW) placeOrder()
                  else continueFrom(step)
                }}
              >
                <StepHeading index={step} title={current.title} description={current.description} focus={navigated} />

                <div className="mt-6">
                  {step === 0 ? (
                    <ContactStep value={contact} onChange={setContact} errors={shownErrors} country={country} />
                  ) : step === 1 ? (
                    <AddressStep value={address} onChange={setAddress} errors={shownErrors} country={country} deliveryCountries={deliveryCountries} onCountryChange={changeCountry} />
                  ) : step === 2 ? (
                    <ShippingStep
                      groups={bag.groups}
                      currency={currency}
                      country={country}
                      deliveryCountries={deliveryCountries}
                      onChange={(b, m) => setShipping((s) => ({ ...s, [b]: m }))}
                      choices={shipping}
                      quote={quote}
                      onRemoveBrand={(b) => bag.groups.find((g) => g.brand.id === b)?.lines.forEach((l) => removeLine(l.variant.id))}
                    />
                  ) : step === 3 ? (
                    <PaymentStep method={method} methods={methods} onMethodChange={changeMethod} country={country} />
                  ) : (
                    <ReviewStep contact={contact} address={address} method={method} groups={bag.groups} currency={currency} country={country} methodFor={methodFor} onEdit={edit} />
                  )}
                </div>

                {attempted[step] && Object.keys(shownErrors).length > 0 ? (
                  <p role="alert" className="mt-5 text-sm text-danger">
                    {Object.keys(shownErrors).length === 1 ? "One field needs attention." : `${Object.keys(shownErrors).length} fields need attention.`}
                  </p>
                ) : null}

                {step === REVIEW ? (
                  <div className="mt-6 grid gap-4">
                    {placeError ? (
                      <div role="alert" className="flex items-start gap-3 rounded-lg border border-danger/40 bg-danger/5 px-4 py-3 text-sm text-ink">
                        <WarningCircleIcon className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
                        <span>{placeError}</span>
                      </div>
                    ) : null}
                    <Notice icon={Package}>
                      {bag.groups.length === 1
                        ? `Placing this order creates one order with ${bag.groups[0].brand.name}.`
                        : `Placing this order creates ${bag.groups.length} orders, one for each brand. Each ships and tracks separately.`}{" "}
                      {paymentsMode === "off"
                        ? "Payments open soon, so orders can't be placed yet. Your cart and these details are saved for when they do."
                        : paymentsMode === "stub"
                          ? "Payments aren't connected here, so nothing is charged and the orders are recorded as awaiting payment confirmation."
                          : `Next, ${providerName} opens to take the payment. Brands start preparing orders once ${providerName} confirms it.`}
                    </Notice>
                    <div className="flex items-baseline justify-between gap-4 border-t border-line-soft pt-4">
                      <span className="text-base text-ink">
                        {totals.total === null ? mainFigure(totals).label : "Total to pay"}
                        <span className="block text-xs text-ink-3">Charged in {currency}</span>
                      </span>
                      <Price amount={mainFigure(totals).amount} currency={currency} size="lg" />
                    </div>
                  </div>
                ) : null}

                {step === REVIEW && paymentsClosed ? (
                  <p id="payments-closed-reason" role="status" className="mt-5 text-sm text-ink-2">
                    {PAYMENTS_OPEN_SOON}
                  </p>
                ) : null}
                {(step === 2 && shippingBlock) || (step === REVIEW && placeBlock) ? (
                  <p id="ship-block-reason" role="status" className="mt-5 text-sm text-ink-2">
                    {step === REVIEW ? placeBlock : shippingBlock}
                  </p>
                ) : null}
                {/* Phones: the step's actions stay within reach at the foot of the screen. */}
                <div className="sticky bottom-0 z-10 -mx-4 mt-8 flex items-center gap-3 border-t border-line-soft bg-obsidian/92 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-xl sm:static sm:mx-0 sm:justify-between sm:border-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
                  {step === 0 ? (
                    <Button asChild variant="secondary" size="lg">
                      {/* Below 380px "Back" and the next-step label share 288px; the full name stays for screen readers. */}
                      <Link href="/bag">
                        Back<span className="max-[379px]:sr-only"> to cart</span>
                      </Link>
                    </Button>
                  ) : (
                    <Button type="button" variant="secondary" size="lg" onClick={() => goTo(step - 1)} disabled={submitting}>
                      Back
                    </Button>
                  )}
                  {step === REVIEW ? (
                    <Button type="submit" variant="primary" size="xl" loading={submitting} disabled={(!!placeBlock || !optionsReady || paymentsClosed) && !submitting} aria-describedby={[paymentsClosed ? "payments-closed-reason" : null, placeBlock ? "ship-block-reason" : null].filter(Boolean).join(" ") || undefined} className="h-12 flex-1 sm:h-14 sm:min-w-64 sm:flex-none">
                      Place order
                    </Button>
                  ) : (
                    <Button type="submit" variant="primary" size="lg" disabled={step === 2 && !!shippingBlock} aria-describedby={step === 2 && shippingBlock ? "ship-block-reason" : undefined} className="flex-1 sm:min-w-56 sm:flex-none">
                      {reviewing ? "Save and review" : nextLabel[step]}
                    </Button>
                  )}
                </div>
              </form>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>

      <OrderSummaryAside {...summaryProps} />
    </div>
    </PriceCurrencyContext.Provider>
  )
}

const PAYMENTS_OPEN_SOON = "Payments open soon. Your cart is saved — you can place your order once payments open."

/** Where a restored draft picks up: the step the shopper was on, or the first earlier step that no longer validates. */
/** "NGN", "NGN and USD", "NGN, GHS and USD". */
function listCurrencies(list: readonly CurrencyCode[]) {
  return list.length <= 1 ? (list[0] ?? "NGN") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`
}

function resumeStep(saved: ReturnType<typeof readCheckoutDraft>, country: CountryCode, currency: CurrencyCode) {
  if (!saved) return 0
  const methods = paymentMethodsFor(country, currency)
  const method = saved.payment && methods.includes(saved.payment.method) ? saved.payment.method : methods[0]
  const errors = [validateContact(saved.contact, country), validateAddress(saved.address, country), {}, validatePayment({ method }, methods)]
  const firstInvalid = errors.findIndex((e) => Object.keys(e).length > 0)
  const target = Math.min(saved.step, REVIEW)
  return firstInvalid === -1 ? target : Math.min(target, firstInvalid)
}

function StepHeading({ index, title, description, focus }: { index: number; title: string; description: string; focus: boolean }) {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focus) ref.current?.focus({ preventScroll: true })
  }, [focus])
  return (
    <div>
      <p className="text-xs text-violet tabular">
        Step {index + 1} of {checkoutSteps.length}
      </p>
      <h2 ref={ref} id={`step-title-${index}`} tabIndex={-1} className="mt-2 font-display text-display-sm text-ink outline-none">
        {title}
      </h2>
      <p className="mt-2 text-sm text-ink-2">{description}</p>
    </div>
  )
}
