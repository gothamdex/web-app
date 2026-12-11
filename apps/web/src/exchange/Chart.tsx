import { CANDLE_INTERVALS, type CandleInterval, type MarketInfo } from "@gothamdex/sdk";
import {
  CandlestickSeries,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import { useEffect, useRef, useState } from "react";
import { useCandles } from "./live";

const INTERVAL_NAME: Record<CandleInterval, string> = {
  60: "1m",
  300: "5m",
  900: "15m",
  3600: "1h",
  14400: "4h",
  86400: "1d",
  604800: "1w",
};

/** A colour of the theme, as the chart library wants it: a value, not a variable. */
function themeColor(name: string, fallback: string): string {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value === "" ? fallback : value;
}

export function Chart({ market }: { market: MarketInfo }) {
  const [interval, setSeconds] = useState<CandleInterval>(300);
  const { candles, history } = useCandles(market.id, interval);
  const holder = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | undefined>(undefined);
  const series = useRef<ISeriesApi<"Candlestick"> | undefined>(undefined);
  // The chart draws numbers: a tick is scaled to dollars where the market says how.
  const scale = market.tickExponent === null ? 1 : 10 ** market.tickExponent;
  const digits = market.tickExponent === null ? 0 : Math.max(0, -market.tickExponent);

  useEffect(() => {
    if (!holder.current) return;
    const made = createChart(holder.current, {
      autoSize: true,
      layout: {
        background: { color: themeColor("--color-surface", "#171a21") },
        textColor: themeColor("--color-text-muted", "#9097a3"),
      },
      grid: {
        vertLines: { color: themeColor("--color-border", "#2a2f3a") },
        horzLines: { color: themeColor("--color-border", "#2a2f3a") },
      },
      timeScale: { timeVisible: true, secondsVisible: false },
    });
    const up = themeColor("--color-buy", "#2fbf8f");
    const down = themeColor("--color-sell", "#ef5a6f");
    series.current = made.addSeries(CandlestickSeries, {
      upColor: up,
      downColor: down,
      borderUpColor: up,
      borderDownColor: down,
      wickUpColor: up,
      wickDownColor: down,
      priceFormat: { type: "price", precision: digits, minMove: 10 ** -digits },
    });
    chart.current = made;
    return () => {
      made.remove();
      chart.current = undefined;
      series.current = undefined;
    };
  }, [digits]);

  useEffect(() => {
    series.current?.setData(
      candles.map((candle) => ({
        time: Math.floor(candle.timeMs / 1_000) as UTCTimestamp,
        open: Number(candle.open) * scale,
        high: Number(candle.high) * scale,
        low: Number(candle.low) * scale,
        close: Number(candle.close) * scale,
      })),
    );
  }, [candles, scale]);

  return (
    <section className="panel chart">
      <div className="tabs">
        {CANDLE_INTERVALS.map((seconds) => (
          <button
            key={seconds}
            type="button"
            className={seconds === interval ? "on" : ""}
            aria-pressed={seconds === interval}
            onClick={() => setSeconds(seconds)}
          >
            {INTERVAL_NAME[seconds]}
          </button>
        ))}
      </div>
      <div ref={holder} className="chart-area" role="img" aria-label={`${market.name} price`} />
      {!history && (
        <p>This node keeps no history: the chart shows only what traded since you opened it.</p>
      )}
    </section>
  );
}
