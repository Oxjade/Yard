import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { bankLogoFor, bankLogos, normaliseBankName } from "./bank-logos"

test("normalises the words banks add and drop", () => {
  assert.equal(normaliseBankName("Guaranty Trust Bank Plc"), "guaranty trust")
  assert.equal(normaliseBankName("Kuda Microfinance Bank Ltd."), "kuda")
  assert.equal(normaliseBankName("First Bank of Nigeria Limited"), "first")
})

test("finds a bank by code first, then by name", () => {
  assert.equal(bankLogoFor({ code: "058" })?.slug, "guaranty-trust-bank")
  assert.equal(bankLogoFor({ code: "999992", name: "Something else" })?.slug, "paycom")
  assert.equal(bankLogoFor({ code: "000013" })?.slug, "guaranty-trust-bank")
  assert.equal(bankLogoFor({ code: "nope", name: "GTBank" })?.slug, "guaranty-trust-bank")
  assert.equal(bankLogoFor({ name: "Guaranty Trust Bank PLC" })?.slug, "guaranty-trust-bank")
  assert.equal(bankLogoFor({ name: "OPay" })?.slug, "paycom")
  assert.equal(bankLogoFor({ name: "Moniepoint Microfinance Bank" })?.slug, "moniepoint-mfb-ng")
  assert.equal(bankLogoFor({ name: "United Bank for Africa Plc" })?.slug, "united-bank-for-africa")
  assert.equal(bankLogoFor({ name: "Barclays" }), null)
  assert.equal(bankLogoFor({}), null)
})

test("every bank Studio offers by name has a logo", () => {
  for (const name of ["Access Bank", "First Bank", "GTBank", "Kuda", "Moniepoint", "OPay", "Providus Bank", "Stanbic IBTC", "UBA", "Wema Bank", "Zenith Bank"])
    assert.ok(bankLogoFor({ name }), name)
})

test("every logo in the index is self-hosted", () => {
  assert.equal(bankLogos.length, 271)
  for (const b of bankLogos) assert.ok(existsSync(join(process.cwd(), "public", b.src)), b.src)
})
