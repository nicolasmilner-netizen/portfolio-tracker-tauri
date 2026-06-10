// Market data fetchers. Run in Rust to avoid browser CORS and keep the door open
// for keyed providers (EODHD) later. M3 = free Yahoo quotes + frankfurter.dev FX.

use serde::{Deserialize, Serialize};

const UA: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";

// ---- Quotes (Yahoo chart endpoint) ----

#[derive(Serialize)]
pub struct QuoteOut {
    pub symbol: String,
    pub price: Option<f64>,
    pub prev_close: Option<f64>,
    pub currency: Option<String>,
    pub ok: bool,
}

#[derive(Deserialize)]
struct YChart {
    chart: YInner,
}
#[derive(Deserialize)]
struct YInner {
    result: Option<Vec<YResult>>,
}
#[derive(Deserialize)]
struct YResult {
    meta: YMeta,
}
#[derive(Deserialize)]
struct YMeta {
    #[serde(rename = "regularMarketPrice")]
    price: Option<f64>,
    #[serde(rename = "chartPreviousClose")]
    prev_close: Option<f64>,
    currency: Option<String>,
}

async fn fetch_one_quote(client: &reqwest::Client, symbol: &str) -> QuoteOut {
    let url = format!(
        "https://query1.finance.yahoo.com/v8/finance/chart/{}?range=1d&interval=1d",
        symbol
    );
    let parsed: Result<YChart, reqwest::Error> = async {
        let resp = client.get(&url).send().await?.error_for_status()?;
        resp.json::<YChart>().await
    }
    .await;

    let none = QuoteOut {
        symbol: symbol.to_string(),
        price: None,
        prev_close: None,
        currency: None,
        ok: false,
    };
    match parsed {
        Ok(yc) => match yc.chart.result.and_then(|mut r| r.drain(..).next()) {
            Some(r) => QuoteOut {
                symbol: symbol.to_string(),
                price: r.meta.price,
                prev_close: r.meta.prev_close,
                currency: r.meta.currency,
                ok: r.meta.price.is_some(),
            },
            None => none,
        },
        Err(_) => none,
    }
}

/// Fetch quotes for many Yahoo symbols concurrently. Failures come back ok:false.
#[tauri::command]
pub async fn fetch_quotes(symbols: Vec<String>) -> Vec<QuoteOut> {
    let client = match reqwest::Client::builder().user_agent(UA).build() {
        Ok(c) => c,
        Err(_) => return vec![],
    };
    futures::future::join_all(symbols.iter().map(|s| fetch_one_quote(&client, s))).await
}

// ---- FX (frankfurter.dev, base -> AUD) ----

#[derive(Serialize)]
pub struct FxOut {
    pub base: String,
    pub rate: Option<f64>,
    pub date: Option<String>,
    pub ok: bool,
}

#[derive(Deserialize)]
struct FrankResp {
    date: Option<String>,
    rates: std::collections::HashMap<String, f64>,
}

async fn fetch_one_fx(client: &reqwest::Client, base: &str) -> FxOut {
    let url = format!(
        "https://api.frankfurter.dev/v1/latest?base={}&symbols=AUD",
        base
    );
    let parsed: Result<FrankResp, reqwest::Error> = async {
        let resp = client.get(&url).send().await?.error_for_status()?;
        resp.json::<FrankResp>().await
    }
    .await;
    match parsed {
        Ok(f) => {
            let rate = f.rates.get("AUD").copied();
            FxOut {
                base: base.to_string(),
                rate,
                date: f.date,
                ok: rate.is_some(),
            }
        }
        Err(_) => FxOut {
            base: base.to_string(),
            rate: None,
            date: None,
            ok: false,
        },
    }
}

/// Fetch base->AUD rates for the given currencies (AUD is skipped). frankfurter.dev
/// (not the ECB-only api.frankfurter.app) so HKD is covered.
#[tauri::command]
pub async fn fetch_fx(bases: Vec<String>) -> Vec<FxOut> {
    let client = match reqwest::Client::builder().user_agent(UA).build() {
        Ok(c) => c,
        Err(_) => return vec![],
    };
    let wanted: Vec<&String> = bases.iter().filter(|b| b.as_str() != "AUD").collect();
    futures::future::join_all(wanted.into_iter().map(|b| fetch_one_fx(&client, b))).await
}

// ---- Candles (Yahoo chart OHLC) ----

#[derive(Serialize)]
pub struct Candle {
    pub time: i64, // unix seconds (used as a Lightweight Charts UTCTimestamp)
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
}

#[derive(Deserialize)]
struct YChartC {
    chart: YInnerC,
}
#[derive(Deserialize)]
struct YInnerC {
    result: Option<Vec<YResultC>>,
}
#[derive(Deserialize)]
struct YResultC {
    timestamp: Option<Vec<i64>>,
    indicators: YIndicators,
}
#[derive(Deserialize)]
struct YIndicators {
    quote: Vec<YQuoteC>,
}
#[derive(Deserialize)]
struct YQuoteC {
    open: Vec<Option<f64>>,
    high: Vec<Option<f64>>,
    low: Vec<Option<f64>>,
    close: Vec<Option<f64>>,
}

/// Daily (or given interval) OHLC candles for a Yahoo symbol. Null gaps dropped.
#[tauri::command]
pub async fn fetch_candles(
    symbol: String,
    range: Option<String>,
    interval: Option<String>,
) -> Vec<Candle> {
    let range = range.unwrap_or_else(|| "6mo".to_string());
    let interval = interval.unwrap_or_else(|| "1d".to_string());
    let client = match reqwest::Client::builder().user_agent(UA).build() {
        Ok(c) => c,
        Err(_) => return vec![],
    };
    let url = format!(
        "https://query1.finance.yahoo.com/v8/finance/chart/{}?range={}&interval={}",
        symbol, range, interval
    );
    let parsed: Result<YChartC, reqwest::Error> = async {
        let resp = client.get(&url).send().await?.error_for_status()?;
        resp.json::<YChartC>().await
    }
    .await;

    let r = match parsed.ok().and_then(|yc| yc.chart.result.and_then(|mut r| r.drain(..).next())) {
        Some(r) => r,
        None => return vec![],
    };
    let ts = match r.timestamp {
        Some(t) => t,
        None => return vec![],
    };
    let q = match r.indicators.quote.into_iter().next() {
        Some(q) => q,
        None => return vec![],
    };
    let mut out = Vec::with_capacity(ts.len());
    for i in 0..ts.len() {
        if let (Some(o), Some(h), Some(l), Some(c)) = (
            q.open.get(i).copied().flatten(),
            q.high.get(i).copied().flatten(),
            q.low.get(i).copied().flatten(),
            q.close.get(i).copied().flatten(),
        ) {
            out.push(Candle {
                time: ts[i],
                open: o,
                high: h,
                low: l,
                close: c,
            });
        }
    }
    out
}
