package space.yardstore.app.features.bag

/** Realistic bodies shaped like the website's routes (src/server/cart CartView, src/server/payments/checkout.ts CheckoutView). */
object BagFixtures {
    private fun line(variantId: String, productId: String, brandId: String, brandName: String, title: String, label: String, qty: Int, unit: Int, status: String = "ok") = """
        {"variantId":"$variantId","productId":"$productId","brandId":"$brandId","title":"$title","variantLabel":"$label",
         "imagePath":"/api/media/img_$productId","qty":$qty,"available":5,"unitPrice":{"amountMinor":$unit,"currency":"NGN"},
         "unitMinor":$unit,"lineMinor":${unit * qty},"status":"$status","unavailableReason":null,"brandName":"$brandName"}
    """.trimIndent()

    private const val ACME_QUOTE = """
        {"brandId":"brd_acme","brandName":"Acme Studio","unavailable":false,"reason":null,"options":[
          {"service":"standard","label":"Standard","available":true,"reason":null,"priceMinor":450000,"currency":"NGN","free":false,
           "estimate":{"basis":"quote","arrivalFrom":"2026-11-18","arrivalTo":"2026-11-20"}},
          {"service":"express","label":"Express","available":true,"reason":null,"priceMinor":900000,"currency":"NGN","free":false,
           "estimate":{"basis":"quote","arrivalFrom":"2026-11-16","arrivalTo":"2026-11-17"}},
          {"service":"pickup","label":"Pickup","available":true,"reason":null,"priceMinor":0,"currency":"NGN","free":true,
           "estimate":{"basis":"quote","arrivalFrom":"2026-11-14","arrivalTo":"2026-11-14"}}
        ]}
    """

    /** Two brands; the second doesn't ship to Nigeria. */
    val CART_NG = """
        {"id":"cart_1","currency":"NGN","itemCount":3,"subtotalMinor":4440000,
         "lines":[${line("var_tee_m", "prd_tee", "brd_acme", "Acme Studio", "Boxy heavyweight tee", "Size M", 2, 1140000)},
                  ${line("var_cargo_32", "prd_cargo", "brd_lagos", "Lagos Uniform", "Cargo pant", "Size 32", 1, 2160000)}],
         "groups":[{"brandId":"brd_acme","variantIds":["var_tee_m"],"subtotalMinor":2280000,"shipping":$ACME_QUOTE},
                   {"brandId":"brd_lagos","variantIds":["var_cargo_32"],"subtotalMinor":2160000,
                    "shipping":{"brandId":"brd_lagos","brandName":"Lagos Uniform","unavailable":true,"reason":"Lagos Uniform doesn't ship to Nigeria yet.","options":[]}}],
         "issues":[],"removedSample":0,"destination":{"country":"NG","city":"Lagos"}}
    """.trimIndent()

    /** One brand, shippable. */
    val CART_OK = """
        {"id":"cart_1","currency":"NGN","itemCount":2,"subtotalMinor":2280000,
         "lines":[${line("var_tee_m", "prd_tee", "brd_acme", "Acme Studio", "Boxy heavyweight tee", "Size M", 2, 1140000)}],
         "groups":[{"brandId":"brd_acme","variantIds":["var_tee_m"],"subtotalMinor":2280000,"shipping":$ACME_QUOTE}],
         "issues":[],"removedSample":0,"destination":{"country":"NG","city":"Lagos"}}
    """.trimIndent()

    /** One brand that ships by courier, before the address: store pickup only, parcel pending. */
    val CART_COURIER = """
        {"id":"cart_1","currency":"NGN","itemCount":2,"subtotalMinor":2280000,
         "lines":[${line("var_tee_m", "prd_tee", "brd_acme", "Acme Studio", "Boxy heavyweight tee", "Size M", 2, 1140000)}],
         "groups":[{"brandId":"brd_acme","variantIds":["var_tee_m"],"subtotalMinor":2280000,
           "shipping":{"brandId":"brd_acme","brandName":"Acme Studio","unavailable":false,"courierPending":true,"options":[
             {"service":"pickup","label":"Acme store, Yaba","available":true,"priceMinor":0,"currency":"NGN","free":true,"key":"pickup"}]}}],
         "issues":[],"removedSample":0,"destination":{"country":"NG","city":"Lagos"}}
    """.trimIndent()

    /** POST /api/shipping/quote with the address: Yard's Standard and Express picks (each via its courier) and the store pickup. */
    val COURIER_QUOTE = """
        {"groups":[{"brandId":"brd_acme","brand":{"id":"brd_acme","name":"Acme Studio"},"handling":[1,2],
          "subtotal":{"amount":2280000,"currency":"NGN"},"unavailable":false,"quoteToken":"q1.x.y","courierAtCheckout":true,
          "options":[
            {"methodId":"c1","service":"standard","label":"Standard","available":true,"price":{"amount":310000,"currency":"NGN"},
             "free":false,"transit":[1,3],"providerId":"courier:shipbubble","guaranteed":false,"key":"c:gig:standard",
             "courier":{"name":"GIG Logistics","image":"https://cdn.example.com/gig.png","eta":"Within 2 days","expiresAt":"2026-11-29T12:00:00.000Z"}},
            {"methodId":"c2","service":"express","label":"Express","available":true,"price":{"amount":520000,"currency":"NGN"},
             "free":false,"transit":[1,1],"providerId":"courier:shipbubble","guaranteed":false,"key":"c:dhl:express",
             "courier":{"name":"DHL","image":null,"eta":null,"expiresAt":"2026-11-29T12:00:00.000Z"}},
            {"methodId":"p1","service":"pickup","label":"Acme store, Yaba","available":true,"price":{"amount":0,"currency":"NGN"},
             "free":true,"transit":[0,0],"providerId":"manual","guaranteed":false,"key":"pickup"}]}],
         "computedAt":"2026-11-29T11:30:00.000Z","expiresAt":"2026-11-29T12:00:00.000Z"}
    """.trimIndent()

    const val COURIER_UNPRICED = "We couldn't get a courier price for this address right now. Check the address or try again in a moment."

    /** The courier had no price for the address: store pickup only, with the reason. */
    val COURIER_FAILED = """
        {"groups":[{"brandId":"brd_acme","brand":{"id":"brd_acme","name":"Acme Studio"},"handling":[1,2],
          "subtotal":{"amount":2280000,"currency":"NGN"},"unavailable":false,"quoteToken":"q1.x.y","courierAtCheckout":true,
          "reason":"$COURIER_UNPRICED",
          "options":[{"methodId":"p1","service":"pickup","label":"Acme store, Yaba","available":true,"price":{"amount":0,"currency":"NGN"},
             "free":true,"transit":[0,0],"providerId":"manual","guaranteed":false,"key":"pickup"}]}],
         "computedAt":"2026-11-29T11:30:00.000Z","expiresAt":"2026-11-29T12:00:00.000Z"}
    """.trimIndent()

    fun checkout(
        status: String,
        authorizationUrl: String?,
        providerStatus: String? = null,
        stub: Boolean = false,
        message: String? = null,
        failureReason: String? = null,
    ): String {
        fun q(s: String?) = if (s == null) "null" else "\"$s\""
        return """
            {"id":"chk_01","status":"$status","reference":"YRD-8F2K","currency":"NGN","subtotalMinor":2280000,"shippingMinor":150000,
             "totalMinor":2430000,"orderIds":["ord_a","ord_b"],"groups":[],"createdAt":"2026-11-13T10:00:00.000Z",
             "expiresAt":"2026-11-13T10:30:00.000Z","paidAt":null,"failureReason":${q(failureReason)},
             "payment":{"id":"pay_01","provider":"${if (stub) "stub" else "paystack"}","status":"initialized","reference":"YRD-8F2K-1",
               "authorizationUrl":${q(authorizationUrl)},"accessCode":null,"stub":$stub,"message":${q(message)},"providerStatus":${q(providerStatus)}}}
        """.trimIndent()
    }

    /** The same answer after the courier's rates moved: Express is gone (its key no longer offered). */
    val COURIER_QUOTE_NO_EXPRESS = """
        {"groups":[{"brandId":"brd_acme","brand":{"id":"brd_acme","name":"Acme Studio"},"handling":[1,2],
          "subtotal":{"amount":2280000,"currency":"NGN"},"unavailable":false,"quoteToken":"q2.x.y","courierAtCheckout":true,
          "options":[
            {"methodId":"c1","service":"standard","label":"Standard","available":true,"price":{"amount":310000,"currency":"NGN"},
             "free":false,"transit":[1,3],"providerId":"courier:shipbubble","guaranteed":false,"key":"c:gig:standard",
             "courier":{"name":"GIG Logistics","image":"https://cdn.example.com/gig.png","eta":"Within 2 days","expiresAt":"2026-11-29T12:30:00.000Z"}},
            {"methodId":"p1","service":"pickup","label":"Acme store, Yaba","available":true,"price":{"amount":0,"currency":"NGN"},
             "free":true,"transit":[0,0],"providerId":"manual","guaranteed":false,"key":"pickup"}]}],
         "computedAt":"2026-11-29T12:00:00.000Z","expiresAt":"2026-11-29T12:30:00.000Z"}
    """.trimIndent()
}
