import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeCryptoSymbol } from "./symbols.ts";

test("normalizeCryptoSymbol reduces pair/product tickers to the base coin", () => {
  assert.equal(normalizeCryptoSymbol("BTC"), "BTC");
  assert.equal(normalizeCryptoSymbol("BTCUSD"), "BTC");
  assert.equal(normalizeCryptoSymbol("BTC-USD"), "BTC");
  assert.equal(normalizeCryptoSymbol("BTC/USD"), "BTC");
  assert.equal(normalizeCryptoSymbol("COINBASE:BTCUSD"), "BTC");
  assert.equal(normalizeCryptoSymbol("ETHUSDT"), "ETH");
  assert.equal(normalizeCryptoSymbol("SOLUSDC"), "SOL");
  assert.equal(normalizeCryptoSymbol("avaxusd"), "AVAX"); // case-insensitive
  assert.equal(normalizeCryptoSymbol("XLMUSD"), "XLM");
});

test("normalizeCryptoSymbol keeps stablecoin bases and never returns empty", () => {
  assert.equal(normalizeCryptoSymbol("USDCUSD"), "USDC"); // base USDC quoted in USD
  assert.equal(normalizeCryptoSymbol("USDTUSD"), "USDT");
  assert.equal(normalizeCryptoSymbol("USD"), "USD"); // too short to strip -> unchanged
});
