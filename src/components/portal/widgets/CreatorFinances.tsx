"use client";

/**
 * Creator Finances — every client's profit & loss, pulled from their own
 * QuickBooks company file, plus the roll-up across all of them.
 *
 * Three things about the data shape drive how this is laid out:
 *
 *  1. Money arrives as integer CENTS and is divided by 100 exactly once, at the
 *     formatter. Summing ~150 clients' books in floats produces totals ending
 *     in .8899999999, which is not something an accounting firm can read out.
 *
 *  2. Connection health and data freshness are separate axes. A client can have
 *     a broken connection AND perfectly good numbers from last night, so the
 *     "needs attention" list shows both — collapsing them means choosing
 *     between hiding usable figures and hiding a problem.
 *
 *  3. The average states its denominator. Averaging over clients we couldn't
 *     read would count a broken connection as a $0 client and drag the firm's
 *     number down by a bug, so those are excluded and named.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CHART,
  ChartLegend,
  LineChart,
  type Series,
} from "@/components/portal/widgets/charts";
import {
  Chip,
  Disclaimer,
  Field,
  Kpi,
  KpiRow,
  LineRow,
  Mono,
  Note,
  Panel,
  SearchSelect,
  SelectInput,
  TableCell,
  TableHead,
} from "@/components/portal/widgets/ui";
import { money2, pct } from "@/lib/widget-format";
import {
  benchmarksFor,
  netMargin,
  primaryBucket,
  type Benchmarks,
} from "@/lib/quickbooks/aggregate";
import { splitCosts } from "@/lib/quickbooks/ledger";
import {
  CATEGORY_LABELS,
  categoriesForSide,
  type CategoryKey,
} from "@/lib/quickbooks/categories";
import {
  COMPARE_KEYS,
  COMPARE_LABELS,
  PERIOD_KEYS,
  PERIOD_LABELS,
  monthLabel,
  monthShortLabel,
  windowLabel,
  type CompareKey,
  type ComparisonWindows,
  type PeriodKey,
} from "@/lib/quickbooks/periods";
import type {
  AccountMeta,
  CreatorFinanceRow,
  FinancesPayload,
  LineItem,
  MoneyCents,
  ProfitAndLossTotals,
} from "@/lib/quickbooks/types";

/** Cents → the dollars every formatter in widget-format expects. */
const usd = (cents: number) => money2(cents / 100);

/** Chart roles resolved through the shared kit so the light theme re-binds them. */
const COLORS = {
  income: CHART.gain,
  expenses: CHART.cost,
  net: CHART.level,
} as const;

/**
 * Operating margin — net operating profit over income. Distinct from
 * netMargin(): this is the number the firm coaches creators against, so it
 * gets the tier treatment below.
 */
function operatingMargin(t: ProfitAndLossTotals): number | null {
  return t.income === 0 ? null : t.netOperatingIncome / t.income;
}

/**
 * The firm's operating-margin targets. Checked in order, first match wins.
 * These drive both the Net operating profit tile's colour and the visible
 * band legend — the legend is on screen (not a tooltip) because this view
 * gets screen-shared when a client presents to THEIR client.
 */
const MARGIN_TIERS = [
  { min: 0.7, range: "70%+", name: "Elite", color: "var(--color-tier-elite)" },
  { min: 0.4, range: "40–70%", name: "Strong", color: "var(--color-tier-good)" },
  { min: 0.2, range: "20–40%", name: "Fair", color: "var(--color-tier-warn)" },
  { min: -Infinity, range: "<20%", name: "Low", color: "var(--color-danger)" },
] as const;

function tierFor(margin: number | null) {
  if (margin === null) return null;
  return MARGIN_TIERS.find((t) => margin >= t.min) ?? MARGIN_TIERS[3];
}

/** The Net operating profit tile — same anatomy as Kpi, tier-coloured value. */
function OperatingProfitKpi({ totals }: { totals: ProfitAndLossTotals }) {
  const margin = operatingMargin(totals);
  const tier = tierFor(margin);
  return (
    <div className="bg-panel px-4 py-3.5">
      <Mono className="text-dusk">Net operating profit</Mono>
      <div
        className="mt-1.5 font-display text-[22px] font-bold tabular-nums transition-colors duration-300"
        style={{ color: tier?.color ?? "var(--color-fog)" }}
      >
        {usd(totals.netOperatingIncome)}
      </div>
      <div className="mt-1 text-[11px] text-dusk">
        {margin === null
          ? "no income this period"
          : `${pct(margin, 0)} operating margin`}
      </div>
    </div>
  );
}

/**
 * The margin scale: a gradient band strip with the current margin marked on
 * it, targets labelled underneath. Doubles as the legend for the tile above.
 */
function OperatingMarginMeter({ totals }: { totals: ProfitAndLossTotals }) {
  const margin = operatingMargin(totals);
  if (margin === null) return null;
  const clamped = Math.max(0, Math.min(1, margin));
  const tier = tierFor(margin)!;
  return (
    <div className="rounded-[16px] border border-edge bg-panel px-5 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Mono className="text-dusk">Operating margin vs. targets</Mono>
        <span
          className="font-display text-[15px] font-bold tabular-nums transition-colors duration-300"
          style={{ color: tier.color }}
        >
          {pct(margin, 0)} · {tier.name}
        </span>
      </div>

      <div
        className="relative mt-3 h-[10px] rounded-full"
        style={{
          background:
            "linear-gradient(90deg, var(--color-danger) 0%, var(--color-danger) 14%, var(--color-tier-warn) 26%, var(--color-tier-warn) 34%, var(--color-tier-good) 46%, var(--color-tier-good) 64%, var(--color-tier-elite) 76%, var(--color-tier-elite) 100%)",
        }}
      >
        {[0.2, 0.4, 0.7].map((t) => (
          <span
            key={t}
            aria-hidden
            className="absolute top-[-2px] h-[14px] w-px bg-night/70"
            style={{ left: `${t * 100}%` }}
          />
        ))}
        <span
          aria-hidden
          className="absolute top-1/2 h-[18px] w-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-night bg-fog shadow transition-[left] duration-500 ease-out"
          style={{ left: `${clamped * 100}%` }}
        />
      </div>

      <div className="relative mt-1 h-[14px] font-mono text-[10px] text-faint">
        {[0.2, 0.4, 0.7].map((t) => (
          <span
            key={t}
            className="absolute -translate-x-1/2"
            style={{ left: `${t * 100}%` }}
          >
            {Math.round(t * 100)}%
          </span>
        ))}
      </div>

      <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
        {[...MARGIN_TIERS].reverse().map((t) => (
          <span
            key={t.range}
            className="inline-flex items-center gap-1.5 font-mono text-[10.5px] text-dusk"
          >
            <span
              aria-hidden
              className="h-2 w-2 rounded-full"
              style={{ background: t.color }}
            />
            {t.range} {t.name}
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * The option list all three pickers share. Searchable rather than a plain
 * select on purpose: the book is ~150 companies, so the operator arrives
 * knowing the name and shouldn't have to scroll to find it.
 */
/** The roster's "no creator" option — see the selection comment above. */
const NONE_LABEL = "— None (whole book) —";

const creatorOptions = (rows: CreatorFinanceRow[]) =>
  rows.map((row) => ({
    value: row.realmId,
    // A disconnected client stays pickable — the firm keeps the history — but
    // the option has to say so, because those figures stopped moving the day
    // the books were handed back.
    label:
      row.connection === "disabled"
        ? `${row.displayName} (disconnected)`
        : row.displayName,
  }));

type Tab = "roster" | "creator" | "mapping";

const TABS: { id: Tab; n: string; label: string }[] = [
  { id: "roster", n: "01", label: "all creators" },
  { id: "creator", n: "02", label: "per creator" },
  { id: "mapping", n: "03", label: "category mapping" },
];

export type ConnectNotice = {
  kind: "connected" | "cancelled" | "expired" | "already-connected" | "error";
  realm?: string;
  name?: string;
} | null;

export default function CreatorFinances({
  initial,
  notice,
}: {
  initial: FinancesPayload;
  notice: ConnectNotice;
}) {
  const [payload, setPayload] = useState(initial);
  const [period, setPeriod] = useState<PeriodKey>(initial.period);
  const [tab, setTab] = useState<Tab>("roster");
  /**
   * Nothing is selected on arrival, deliberately.
   *
   * This used to land on the first creator alphabetically, which put one
   * client's figures on screen for no reason anyone could name — and on a
   * screen-shared call, in front of a reader who has no way to tell "the one
   * you asked about" from "whoever sorts first". The firm-wide roll-up is the
   * honest default; a creator appears when someone picks one.
   *
   * The exception is a company connected seconds ago: that IS a named reason.
   * Chosen in the initialiser rather than by an effect that would re-render.
   */
  const [selected, setSelected] = useState<string | null>(
    (notice?.kind === "connected" ? notice.realm : null) ?? null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [banner, setBanner] = useState<ConnectNotice>(notice);
  /**
   * Growth comparison, shared by both tabs the way the selection is: turning it
   * on in the table and opening a creator's breakdown should land on that
   * creator compared the same way. Off on arrival — the plain period is the
   * view most people came for.
   */
  const [compare, setCompare] = useState<CompareMode>("off");

  /**
   * Last request wins. Mattered little when only the period selector called
   * this, but a mapping change refetches too — so a run of quick edits puts
   * several loads in flight at once, and an early one landing late would put
   * the pre-edit figures back on screen and leave them there.
   */
  const loadSeq = useRef(0);

  const load = useCallback(async (next: PeriodKey) => {
    const seq = ++loadSeq.current;
    setBusy("load");
    setError("");
    try {
      const res = await fetch(`/api/portal/quickbooks/finances?period=${next}`);
      const data = await res.json();
      if (seq !== loadSeq.current) return;
      if (!res.ok || !data?.ok) throw new Error(data?.message);
      setPayload(data as FinancesPayload);
    } catch {
      if (seq === loadSeq.current) setError("Couldn't load the latest figures — try again.");
    } finally {
      if (seq === loadSeq.current) setBusy(null);
    }
  }, []);

  const sync = useCallback(
    async (realmId: string) => {
      setBusy(realmId);
      setError("");
      try {
        const res = await fetch("/api/portal/quickbooks/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ realmId }),
        });
        const data = await res.json();
        if (!res.ok || !data?.ok) throw new Error(data?.message);
        if (!data.result?.ok) setError(data.result?.message ?? "That sync didn't complete.");
      } catch {
        setError("Couldn't reach QuickBooks — try again.");
      } finally {
        setBusy(null);
      }
      await load(period);
    },
    [load, period],
  );

  /**
   * Hand a client's books back. Registered with Intuit as the app's disconnect
   * destination, so this control is the reason that URL resolves to something
   * actionable rather than a dashboard you can only look at.
   *
   * Worth the confirm: it revokes our refresh token at Intuit, so there is no
   * undo — coming back means signing in to QuickBooks and picking the company
   * out of the list again.
   */
  const disconnect = useCallback(
    async (row: CreatorFinanceRow) => {
      if (
        !confirm(
          `Disconnect ${row.displayName}? This revokes our access at Intuit. Reconnecting means signing in and picking the company again.`,
        )
      )
        return;
      setBusy(`disconnect:${row.realmId}`);
      setError("");
      try {
        const res = await fetch(
          `/api/portal/quickbooks/connections/${row.realmId}`,
          { method: "DELETE" },
        );
        const data = await res.json();
        if (!res.ok || !data?.ok) throw new Error(data?.message);
        // The route drops our credentials whether or not Intuit confirms the
        // revocation, because a connection we can't reach is exactly when
        // staff most need to be able to remove it. Say so rather than let a
        // half-done disconnect read as a clean one.
        if (!data.revoked) {
          setError(
            `Disconnected ${row.displayName} here, but Intuit didn't confirm the revocation — remove DeCypher from that company in QuickBooks to be certain.`,
          );
        }
      } catch {
        setError("Couldn't disconnect — try again.");
        setBusy(null);
        return;
      }
      setBusy(null);
      await load(period);
    },
    [load, period],
  );

  /**
   * A company connected seconds ago has no figures yet, and waiting for the
   * overnight cron to prove the connection works is a poor first impression —
   * so the dashboard kicks the first sync on arrival.
   *
   * It can't be fired from the callback route: the serverless function is
   * frozen once it returns a redirect, so anything not awaited there simply
   * never runs, and awaiting it would park staff on a spinner through two more
   * round trips.
   *
   * Written as an external action whose results land in callbacks, rather than
   * calling the shared sync() helper — that one sets state synchronously, which
   * inside an effect means a cascading render.
   */
  useEffect(() => {
    if (notice?.kind !== "connected" || !notice.realm) return;
    let cancelled = false;

    fetch("/api/portal/quickbooks/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ realmId: notice.realm }),
    })
      .then(() => fetch(`/api/portal/quickbooks/finances?period=${initial.period}`))
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data?.ok) setPayload(data as FinancesPayload);
      })
      .catch(() => {
        if (!cancelled) setError("Connected, but the first sync didn't complete. Try Sync now.");
      });

    return () => {
      cancelled = true;
    };
  }, [notice, initial.period]);

  const changePeriod = (next: PeriodKey) => {
    setPeriod(next);
    void load(next);
  };

  // Computed here rather than in Roster so a future tab reads the same two
  // numbers, and recomputed only when the payload does — it walks every row.
  const benchmarks = useMemo(
    () => benchmarksFor(payload.rows, payload.aggregate.primaryCurrency),
    [payload.rows, payload.aggregate.primaryCurrency],
  );

  /**
   * The clients we still hold books for.
   *
   * Disconnecting keeps the document and the last-good snapshot — the firm
   * wants the history, and aggregateRows has always skipped `disabled` when it
   * sums. What hadn't skipped it were the counts and lists AROUND that
   * aggregate, so a handed-back client kept being counted as connected and kept
   * a line in the roster table under figures the totals no longer included.
   * Every roster-level count reads this; the history stays one tab over.
   */
  const live = useMemo(
    () => payload.rows.filter((r) => r.connection !== "disabled"),
    [payload.rows],
  );
  const disconnected = useMemo(
    () => payload.rows.filter((r) => r.connection === "disabled"),
    [payload.rows],
  );

  // All THREE tabs read the same selection, so picking a creator in the
  // comparison and opening their breakdown — or their account map — lands on the
  // one you were just looking at. The mapping tab used to hold its own state,
  // initialised to the first client, so it silently ignored the creator you had
  // open and threw away the one you picked in it the moment you left the tab.
  // No fallback: none means none, on every tab. Each one renders its picker
  // above an empty state rather than quietly standing in a creator of its own
  // choosing.
  const current = payload.rows.find((r) => r.realmId === selected) ?? null;
  // "" is the roster picker's None option — the same nothing as null.
  const select = useCallback((realmId: string) => setSelected(realmId || null), []);

  if (!payload.rows.length) {
    return (
      <div>
        <Header period={period} onPeriod={changePeriod} years={payload.years ?? []} disabled />
        {banner ? <NoticeBanner notice={banner} onDismiss={() => setBanner(null)} /> : null}
        <FirstRun />
        <Disclaimer>
          Figures come straight from each client&rsquo;s QuickBooks company file and are only
          as current as their bookkeeping. Not a substitute for a filed return.
        </Disclaimer>
      </div>
    );
  }

  return (
    <div>
      <Header
        period={period}
        onPeriod={changePeriod}
        years={payload.years ?? []}
        disabled={busy === "load"}
      />

      {banner ? <NoticeBanner notice={banner} onDismiss={() => setBanner(null)} /> : null}
      {error ? (
        <p className="mb-4 text-[12.5px] text-danger" role="status">
          {error}
        </p>
      ) : null}

      <nav role="tablist" aria-label="Creator finances views" className="mb-6 flex gap-0.5 border-b border-edge">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px cursor-pointer border-b-2 px-3.5 py-2.5 font-mono text-[11px] uppercase tracking-[1px] transition-colors duration-150 ${
              tab === t.id
                ? "border-magenta text-fog"
                : "border-transparent text-dusk hover:text-mist"
            }`}
          >
            <span className="mr-1.5 text-magenta">{t.n}</span>
            {t.label}
          </button>
        ))}
      </nav>

      {tab === "roster" ? (
        <Roster
          payload={payload}
          live={live}
          disconnected={disconnected}
          benchmarks={benchmarks}
          selected={current}
          busy={busy}
          compare={compare}
          onCompare={setCompare}
          onSelect={select}
          onOpen={(realmId) => {
            setSelected(realmId);
            setTab("creator");
          }}
          onSync={sync}
        />
      ) : null}

      {tab === "creator" ? (
        <CreatorDetail
          rows={payload.rows}
          selected={current}
          windows={payload.comparison ?? null}
          compare={compare}
          onCompare={setCompare}
          onSelect={select}
          onSync={sync}
          onDisconnect={disconnect}
          busy={busy}
        />
      ) : null}

      {/* Live clients only. Mapping reads a chart of accounts from QuickBooks,
          which is exactly what a disconnected company no longer answers — so a
          disconnected selection reads here as no selection, and the tab prompts
          for one rather than standing in a client of its own choosing. Picking
          one here still moves the selection for the other two tabs. */}
      {tab === "mapping" ? (
        <Mapping
          rows={live}
          realmId={
            current && current.connection !== "disabled" ? current.realmId : ""
          }
          onSelect={select}
          onSaved={() => void load(period)}
        />
      ) : null}

      <Disclaimer>
        Figures come straight from each client&rsquo;s QuickBooks company file, on an accrual
        basis, and are only as current as their bookkeeping. Totals follow QuickBooks&rsquo; own
        section summaries so they reconcile against what the client sees in their books.
      </Disclaimer>
    </div>
  );
}

/* ──────────────────────────── chrome ──────────────────────────── */

function Header({
  period,
  onPeriod,
  years,
  disabled,
}: {
  period: PeriodKey;
  onPeriod: (p: PeriodKey) => void;
  /** Fiscal years the cache can answer for, newest first. */
  years: number[];
  disabled?: boolean;
}) {
  // The page owns the title block (see the refund-calculator page); this is
  // just the tool's own controls.
  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <Field label="Period" className="w-[200px]">
          <SelectInput
            value={period}
            disabled={disabled}
            onChange={(e) => onPeriod(e.target.value as PeriodKey)}
          >
            {/* Relative periods first, then the specific years the cache
                actually holds. Years come from the payload rather than the
                calendar so the list can't offer one that slices to nothing. */}
            {PERIOD_KEYS.filter((k) => k !== "all-time").map((key) => (
              <option key={key} value={key}>
                {PERIOD_LABELS[key]}
              </option>
            ))}
            {years.length ? (
              <optgroup label="Full year">
                {years.map((y) => (
                  <option key={y} value={`year-${y}`}>
                    {y}
                  </option>
                ))}
              </optgroup>
            ) : null}
            <option value="all-time">{PERIOD_LABELS["all-time"]}</option>
          </SelectInput>
        </Field>

        {/* A real anchor, not next/link: this hits an API route that 302s to
            Intuit's consent screen on another origin. A client-side transition
            can't follow that, and the OAuth state cookie is SameSite=Lax, which
            requires a top-level navigation to come back. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a
          href="/api/portal/quickbooks/connect"
          className="cursor-pointer rounded-full border border-magenta/50 bg-magenta/10 px-4 py-2 font-mono text-[11px] uppercase tracking-[1px] text-magenta transition-colors duration-150 hover:border-magenta hover:bg-magenta/15"
        >
          + Add a client
        </a>
      </div>
    </>
  );
}

const NOTICE_COPY: Record<NonNullable<ConnectNotice>["kind"], (n: NonNullable<ConnectNotice>) => string> = {
  connected: () => "Connected. Pulling this client's figures now — it takes a few seconds.",
  cancelled: () => "No company was connected — the QuickBooks window was closed.",
  expired: () => "That took too long and the connect link expired. Try Add a client again.",
  "already-connected": (n) =>
    `That QuickBooks company is already connected as “${n.name ?? "another client"}”. ` +
    `Pick a different company, or reconnect from that client's row.`,
  error: () => "QuickBooks couldn't complete the connection. Try again.",
};

function NoticeBanner({
  notice,
  onDismiss,
}: {
  notice: NonNullable<ConnectNotice>;
  onDismiss: () => void;
}) {
  const good = notice.kind === "connected";
  return (
    <div
      role="status"
      className={`mb-5 flex items-start justify-between gap-4 rounded-[14px] border px-4 py-3 text-[13px] ${
        good
          ? "border-teal/40 bg-teal/[0.07] text-teal"
          : "border-ember/40 bg-ember/[0.07] text-ember"
      }`}
    >
      <span>{NOTICE_COPY[notice.kind](notice)}</span>
      <button
        onClick={onDismiss}
        aria-label="Dismiss"
        className="cursor-pointer text-current opacity-60 transition-opacity hover:opacity-100"
      >
        ✕
      </button>
    </div>
  );
}

/** The state the firm is in before a single company is connected. */
function FirstRun() {
  return (
    <Panel title="No companies connected yet">
      <p className="text-[13.5px] leading-relaxed text-mist">
        Each client&rsquo;s books are a separate QuickBooks company file, so each one is
        connected once. Hit <strong className="text-fog">Add a client</strong>
        {" "}and pick them from Intuit&rsquo;s company list — because the firm signs in with
        a QuickBooks Online Accountant login, every client you have access to is already
        in that list.
      </p>
      <Note>
        Their company name, currency and fiscal year fill themselves in, and the first
        set of figures appears a few seconds later. After that it&rsquo;s unattended:
        connections refresh themselves and the books re-sync nightly. The only reason a
        client ever needs reconnecting is if they revoke access on their side.
      </Note>
    </Panel>
  );
}

/* ──────────────────────── all creators ──────────────────────── */

/**
 * The firm-wide roll-up, then one creator read against the book.
 *
 * This was a row per connected company, which is the obvious shape and the
 * wrong one: at ~150 clients it's a wall of figures nobody scans, and the
 * question actually asked on a call — how does *this* creator sit against the
 * rest of the book — was the one thing you had to work out in your head.
 *
 * So the totals stay in the tiles, the list collapses to a picker, and the
 * table is a creator read against two benchmark rows. There's no total line in
 * it because the total is the strip directly above; printing it twice invites
 * the reader to check whether the two agree.
 */
function Roster({
  payload,
  live,
  disconnected,
  benchmarks,
  selected,
  busy,
  compare,
  onCompare,
  onSelect,
  onOpen,
  onSync,
}: {
  payload: FinancesPayload;
  compare: CompareMode;
  onCompare: (mode: CompareMode) => void;
  /** Clients we still hold books for — what every count on this tab is about. */
  live: CreatorFinanceRow[];
  /** Handed back. Kept for their history, out of every total and count here. */
  disconnected: CreatorFinanceRow[];
  benchmarks: Benchmarks;
  selected: CreatorFinanceRow | null;
  busy: string | null;
  onSelect: (realmId: string) => void;
  onOpen: (realmId: string) => void;
  onSync: (realmId: string) => void;
}) {
  const bucket = primaryBucket(payload.aggregate);
  const { excluded, mixedCurrency, primaryCurrency } = payload.aggregate;
  const d = selected?.data ?? null;
  // Either benchmark can be put away: which one the firm reads against is a
  // house preference, and on a client call the row nobody is talking about is
  // just another number to be asked about.
  const [showAverage, setShowAverage] = useState(true);
  const [showMedian, setShowMedian] = useState(true);
  // Live clients, plus whichever disconnected one is currently selected — the
  // selection is shared with the per-creator tab, and a picker that can't name
  // its own value renders blank next to a table full of that client's figures.
  // None leads: it's the default, and it's how you get back to the firm-wide
  // view without reloading the page.
  const options = useMemo(
    () => [
      { value: "", label: NONE_LABEL },
      ...creatorOptions(
        payload.rows.filter(
          (r) => r.connection !== "disabled" || r.realmId === selected?.realmId,
        ),
      ),
    ],
    [payload.rows, selected],
  );

  // Losing the table loses the at-a-glance read on which connections are
  // broken, so the unhealthy rows keep a home of their own. `disabled` is
  // deliberately off rather than failing, and the aggregate skips it too.
  const excludedIds = new Set(excluded.map((e) => e.realmId));
  const attention = live.filter(
    (row) =>
      excludedIds.has(row.realmId) ||
      row.connection === "reconnect-required" ||
      row.connection === "error" ||
      row.stale,
  );

  return (
    <div className="flex flex-col gap-5">
      <KpiRow cols={4}>
        <Kpi label="Total income" value={usd(bucket.income)} sub={`${bucket.count} creators`} />
        <Kpi label="Total expenses" value={usd(bucket.expenses + bucket.costOfGoodsSold)} />
        <OperatingProfitKpi totals={bucket} />
        <Kpi
          label="Net profit"
          value={usd(bucket.netIncome)}
          tone={bucket.netIncome >= 0 ? "pos" : "neg"}
          sub={marginLabel(bucket)}
        />
      </KpiRow>

      <OperatingMarginMeter totals={bucket} />

      {mixedCurrency ? (
        <Callout>
          These clients&rsquo; books aren&rsquo;t all in the same currency. The totals above cover{" "}
          <strong className="text-fog">{primaryCurrency}</strong>{" "}only — other currencies are
          reported separately rather than added together.
        </Callout>
      ) : null}

      <Panel
        title="Creator vs. the book"
        action={
          <span className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
            <Mono className="text-dusk">
              {live.length} connected
              {disconnected.length ? ` · ${disconnected.length} disconnected` : ""}
            </Mono>
            <span className="flex items-center gap-2.5">
              <RowToggle on={showAverage} onToggle={() => setShowAverage((v) => !v)}>
                Average
              </RowToggle>
              <RowToggle on={showMedian} onToggle={() => setShowMedian((v) => !v)}>
                Median
              </RowToggle>
            </span>
          </span>
        }
        bodyClassName="px-0 py-0"
      >
        <div className="flex flex-wrap items-end justify-between gap-3 px-4 py-3.5">
          <SearchSelect
            label="Creator"
            className="w-[280px]"
            value={selected?.realmId ?? ""}
            onChange={onSelect}
            options={options}
            placeholder="Search creators…"
            emptyLabel="No creator by that name."
          />

          {selected ? (
            <div className="flex items-center gap-3 pb-1">
              <StatusCell row={selected} />
              <button
                onClick={() => onOpen(selected.realmId)}
                className="cursor-pointer whitespace-nowrap font-mono text-[10.5px] uppercase tracking-[1px] text-dusk transition-colors duration-150 hover:text-fog"
              >
                Full breakdown →
              </button>
            </div>
          ) : null}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[680px] border-collapse text-[13px]">
            <thead>
              <tr>
                <TableHead align="left">{""}</TableHead>
                <TableHead>Income</TableHead>
                <TableHead>Expenses</TableHead>
                <TableHead>Net operating</TableHead>
                <TableHead>Net profit</TableHead>
                <TableHead>Margin</TableHead>
              </tr>
            </thead>
            <tbody>
              <tr>
                <TableCell align="left">
                  {selected ? (
                    <span className="font-display font-semibold text-fog">
                      {selected.displayName}
                    </span>
                  ) : (
                    <span className="font-body text-dusk">No creator selected</span>
                  )}
                </TableCell>
                {d ? <TotalCells totals={d} /> : <BlankCells />}
              </tr>
              {showAverage ? (
                <BenchmarkRows
                  label="Average"
                  count={benchmarks.count}
                  totals={benchmarks.average}
                  row={d}
                />
              ) : null}
              {showMedian ? (
                <BenchmarkRows
                  label="Median"
                  count={benchmarks.count}
                  totals={benchmarks.median}
                  row={d}
                />
              ) : null}
            </tbody>
          </table>
        </div>

        <div className="px-4 pb-4">
          {showAverage || showMedian ? (
            <Note>
              Benchmark rows cover the {benchmarks.count} creators with income this
              period
              {benchmarks.zeroIncome
                ? `, and leave out ${benchmarks.zeroIncome} showing none`
                : ""}
              {" "}— a zero there is nearly always books that haven&rsquo;t been done
              yet rather than a creator who earned nothing, and averaging those in
              drags the whole book down.{" "}
              {showMedian ? (
                <>
                  The median is taken column by column, so unlike a creator&rsquo;s
                  own row its lines don&rsquo;t add across.{" "}
                </>
              ) : null}
              Difference is this creator minus the row above it, with the share of
              that row alongside. Expenses aren&rsquo;t colour-coded: a creator
              billing three times the average is supposed to spend more than it, so
              above-average spend isn&rsquo;t a finding on its own — the net lines
              are.
            </Note>
          ) : (
            <Note>
              Both benchmark rows are hidden — turn one back on from the header.
            </Note>
          )}
        </div>
      </Panel>

      <AllCreatorsTable
        rows={live}
        disconnected={disconnected}
        windows={payload.comparison ?? null}
        compare={compare}
        onCompare={onCompare}
        onOpen={onOpen}
      />

      {attention.length ? (
        <Panel title={`Needs attention (${attention.length})`} bodyClassName="px-0 py-0">
          {attention.map((row) => (
            <div
              key={row.realmId}
              className="flex flex-wrap items-center justify-between gap-3 border-t border-edge px-4 py-2.5 first:border-t-0"
            >
              <button
                onClick={() => onSelect(row.realmId)}
                className="cursor-pointer text-left text-[13px] text-fog transition-colors duration-150 hover:text-magenta"
              >
                {row.displayName}
              </button>
              <div className="flex items-center gap-3">
                {excludedIds.has(row.realmId) ? (
                  <span className="text-[11px] text-dusk">left out of the totals</span>
                ) : null}
                <StatusCell row={row} />
                {row.connection === "reconnect-required" ? (
                  // Same top-level navigation as "Add a client" — reconnecting
                  // and onboarding are one code path.
                  // eslint-disable-next-line @next/next/no-html-link-for-pages
                  <a
                    href="/api/portal/quickbooks/connect"
                    className="cursor-pointer font-mono text-[10.5px] uppercase tracking-[1px] text-ember hover:text-fog"
                  >
                    Reconnect
                  </a>
                ) : (
                  <button
                    onClick={() => onSync(row.realmId)}
                    disabled={busy === row.realmId}
                    className="cursor-pointer font-mono text-[10.5px] uppercase tracking-[1px] text-dusk transition-colors duration-150 hover:text-fog disabled:cursor-default disabled:opacity-40"
                  >
                    {busy === row.realmId ? "Syncing…" : "Sync"}
                  </button>
                )}
              </div>
            </div>
          ))}
          {excluded.length ? (
            <div className="px-4 pb-4">
              <Note>
                The ones marked left out of the totals are excluded rather than counted
                as zero — a connection we can&rsquo;t read isn&rsquo;t a client who earned
                nothing, and treating it as one would pull the average down by a bug.
              </Note>
            </div>
          ) : null}
        </Panel>
      ) : null}
    </div>
  );
}

/** Show/hide for one benchmark row. Marker plus colour — colour alone on a
    two-word label is a coin toss as to which state is "on". */
function RowToggle({
  on,
  onToggle,
  children,
}: {
  on: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={`flex cursor-pointer items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-[1px] transition-colors duration-150 hover:text-fog ${
        on ? "text-magenta" : "text-dusk"
      }`}
    >
      <span aria-hidden>{on ? "◉" : "○"}</span>
      {children}
    </button>
  );
}

/**
 * One benchmark and, when a creator is selected, that creator's distance from
 * it. The pair is one unit: a difference row detached from the row it's a
 * difference FROM is exactly the ambiguity two benchmarks would introduce.
 */
function BenchmarkRows({
  label,
  count,
  totals,
  row,
}: {
  label: string;
  /** Rendered, never implied — a benchmark over a different set is a different number. */
  count: number;
  totals: ProfitAndLossTotals;
  row: ProfitAndLossTotals | null;
}) {
  return (
    <>
      <tr className="border-t-2 border-edge-mid">
        <TableCell align="left">
          <span className="text-mist">{label}</span>{" "}
          <span className="ml-1 font-body text-[11px] text-dusk">
            of {count} creators
          </span>
        </TableCell>
        <TotalCells totals={totals} />
      </tr>
      {row ? (
        <tr>
          <TableCell align="left">
            <span className="font-body text-[12.5px] text-dusk">
              vs. {label.toLowerCase()}
            </span>
          </TableCell>
          <DiffCells row={row} benchmark={totals} />
        </tr>
      ) : null}
    </>
  );
}

function TotalCells({ totals }: { totals: ProfitAndLossTotals }) {
  return (
    <>
      <TableCell>{usd(totals.income)}</TableCell>
      <TableCell>{usd(totals.expenses + totals.costOfGoodsSold)}</TableCell>
      <TableCell>{usd(totals.netOperatingIncome)}</TableCell>
      <TableCell>
        <span className={totals.netIncome >= 0 ? "text-teal" : "text-danger"}>
          {usd(totals.netIncome)}
        </span>
      </TableCell>
      <TableCell>{marginLabel(totals) ?? "—"}</TableCell>
    </>
  );
}

/* ─────────────────────── all creators, sortable ─────────────────────── */

type SortKey = "name" | "income" | "expenses" | "netOperatingIncome" | "netIncome" | "margin";
/** The comparison's columns — a separate set, with its own remembered sort. */
type GrowthSortKey = "name" | "before" | "after" | "growth" | "growthPct";

type Sort<K extends string> = { key: K; dir: "asc" | "desc" };
type Column<K extends string> = { key: K; label: string; align: "left" | "right" };

const SORT_COLUMNS: Column<SortKey>[] = [
  { key: "name", label: "Creator", align: "left" },
  { key: "income", label: "Income", align: "right" },
  { key: "expenses", label: "Expenses", align: "right" },
  { key: "netOperatingIncome", label: "Net operating", align: "right" },
  { key: "netIncome", label: "Net profit", align: "right" },
  { key: "margin", label: "Margin", align: "right" },
];

/** Same column click, other direction; new column, its natural direction. */
function nextSort<K extends string>(current: Sort<K>, key: K): Sort<K> {
  if (key === current.key) return { key, dir: current.dir === "asc" ? "desc" : "asc" };
  // Names read naturally A→Z; money reads naturally biggest-first.
  return { key, dir: key === "name" ? "asc" : "desc" };
}

/** Sort value for a row, or null when there are no readable books. */
function sortValue(row: CreatorFinanceRow, key: SortKey): number | string | null {
  if (key === "name") return row.displayName.toLowerCase();
  const t = row.data;
  if (!t) return null;
  if (key === "expenses") return expensesOf(t);
  if (key === "margin") return netMargin(t);
  return t[key];
}

/* ── growth comparison ── */

type CompareMode = "off" | CompareKey;

type GrowthMetric = "income" | "expenses" | "netOperatingIncome" | "netIncome" | "margin";

const GROWTH_METRICS: { key: GrowthMetric; label: string }[] = [
  { key: "income", label: "Income" },
  { key: "expenses", label: "Expenses" },
  { key: "netOperatingIncome", label: "Net operating" },
  { key: "netIncome", label: "Net profit" },
  { key: "margin", label: "Margin" },
];

function metricOf(t: ProfitAndLossTotals, metric: GrowthMetric): number | null {
  if (metric === "expenses") return expensesOf(t);
  if (metric === "margin") return netMargin(t);
  return t[metric];
}

/** One creator, one metric, two windows. Every field null-able on its own. */
type Growth = {
  before: number | null;
  after: number | null;
  /** after − before: cents, or a ratio for margin (printed as points). */
  growth: number | null;
  growthPct: number | null;
};

/**
 * Growth is withheld — not zeroed — where either side shows no income.
 *
 * A $0 year in this book is nearly always books that aren't in QuickBooks yet,
 * the same reasoning that keeps zero-income creators out of the benchmarks. A
 * creator whose 2025 was never entered would otherwise "grow" by their entire
 * 2026 and top every growth sort, and one whose 2026 isn't done yet would sit
 * at the bottom at −100%. Both are findings about bookkeeping, not growth.
 *
 * The percentage is dropped as well when the starting figure isn't positive —
 * the same rule as the benchmark differences: "+240% of a −$4,000 loss" says
 * nothing. Margin has no percentage at all; a ratio moves in points.
 */
function growthOf(row: CreatorFinanceRow, mode: CompareKey, metric: GrowthMetric): Growth | null {
  const c = row.comparison;
  if (!c) return null;
  const a = c[mode];
  const b = c.current;
  const before = a ? metricOf(a, metric) : null;
  const after = b ? metricOf(b, metric) : null;
  if (!a || !b || a.income === 0 || b.income === 0 || before === null || after === null) {
    return { before, after, growth: null, growthPct: null };
  }
  const growth = after - before;
  const growthPct = metric !== "margin" && before > 0 ? growth / before : null;
  return { before, after, growth, growthPct };
}

/** Generic over the two column sets; unknowns last in both directions. */
function compareRows<T>(
  a: T,
  b: T,
  value: (x: T) => number | string | null,
  name: (x: T) => string,
  dir: "asc" | "desc",
): number {
  const va = value(a);
  const vb = value(b);
  if (va == null && vb == null) return name(a).localeCompare(name(b));
  if (va == null) return 1;
  if (vb == null) return -1;
  const cmp =
    typeof va === "string" && typeof vb === "string"
      ? va.localeCompare(vb)
      : Number(va) - Number(vb);
  return dir === "asc" ? cmp : -cmp;
}

/**
 * Every connected creator, one row each, sortable on any column.
 *
 * Collapsed by default and deliberately so — the panel above it exists because
 * a wall of 150 rows is not a thing anyone scans, and that reasoning still
 * holds for the DEFAULT view. What it didn't account for is the other job:
 * "who are my top five by margin", which a picker genuinely cannot answer. So
 * the table comes back as an explicit opt-in, sorted rather than alphabetical.
 *
 * Rows with no readable books always sink to the bottom regardless of
 * direction — they aren't "worst", they're unknown, and letting them top a
 * descending sort would be a lie about who is doing badly.
 *
 * Compare swaps the columns for one metric across two windows — the period
 * and the one before it — with growth in dollars and percent, laid out the way
 * QuickBooks' own comparison report is. One metric at a time because the
 * question is "who grew", and five metrics × four columns is the wall this
 * panel exists to avoid. The two column sets keep their own sort, so flipping
 * compare on and off doesn't lose either.
 */
function AllCreatorsTable({
  rows,
  disconnected,
  windows,
  compare,
  onCompare,
  onOpen,
}: {
  /** Live connections only — the count in the header is this list's length. */
  rows: CreatorFinanceRow[];
  /** Handed back. Off by default; shown on request, never counted. */
  disconnected: CreatorFinanceRow[];
  /** Calendar-year comparison windows, for the headers. Null for "all time". */
  windows: FinancesPayload["comparison"];
  /** Shared with the per-creator tab, like the selection. */
  compare: CompareMode;
  onCompare: (mode: CompareMode) => void;
  onOpen: (realmId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [plainSort, setPlainSort] = useState<Sort<SortKey>>({ key: "income", dir: "desc" });
  const [growthSort, setGrowthSort] = useState<Sort<GrowthSortKey>>({
    key: "growth",
    dir: "desc",
  });
  const [withDisconnected, setWithDisconnected] = useState(false);
  const [metric, setMetric] = useState<GrowthMetric>("income");

  // Derived, not stored: switching the page to "all time" mid-comparison
  // leaves `compare` set, and the table falls back until there's a period
  // with something before it again.
  const mode: CompareKey | null = compare !== "off" && windows ? compare : null;
  // Margin has no % column; a sort parked on it falls back to its neighbour.
  const activeGrowthSort: Sort<GrowthSortKey> =
    metric === "margin" && growthSort.key === "growthPct"
      ? { key: "growth", dir: growthSort.dir }
      : growthSort;

  const shown = useMemo(
    () => (withDisconnected ? [...rows, ...disconnected] : rows),
    [rows, disconnected, withDisconnected],
  );

  const sorted = useMemo(() => {
    const out = shown.map((row) => ({
      row,
      growth: mode ? growthOf(row, mode, metric) : null,
    }));
    const name = (x: (typeof out)[number]) => x.row.displayName;
    out.sort((a, b) =>
      mode
        ? compareRows(
            a,
            b,
            (x) =>
              activeGrowthSort.key === "name"
                ? x.row.displayName.toLowerCase()
                : (x.growth?.[activeGrowthSort.key] ?? null),
            name,
            activeGrowthSort.dir,
          )
        : compareRows(a, b, (x) => sortValue(x.row, plainSort.key), name, plainSort.dir),
    );
    return out;
  }, [shown, mode, metric, activeGrowthSort.key, activeGrowthSort.dir, plainSort]);

  const columns: Column<string>[] =
    mode && windows
      ? [
          { key: "name", label: "Creator", align: "left" },
          { key: "before", label: windowLabel(windows[mode]), align: "right" },
          { key: "after", label: windowLabel(windows.current), align: "right" },
          { key: "growth", label: metric === "margin" ? "Change" : "Growth", align: "right" },
          ...(metric === "margin"
            ? []
            : [{ key: "growthPct", label: "Growth %", align: "right" } as const]),
        ]
      : SORT_COLUMNS;
  const sort: Sort<string> = mode ? activeGrowthSort : plainSort;

  const toggle = (key: string) => {
    if (mode) setGrowthSort(nextSort(activeGrowthSort, key as GrowthSortKey));
    else setPlainSort((s) => nextSort(s, key as SortKey));
  };

  return (
    <Panel
      title="All creators"
      action={
        <span className="flex items-center gap-3">
          {/* Disconnected books are history, not roster: off by default, and
              the count above never includes them either way. */}
          {open && disconnected.length ? (
            <button
              type="button"
              onClick={() => setWithDisconnected((v) => !v)}
              className={`cursor-pointer font-mono text-[10.5px] uppercase tracking-[1px] transition-colors duration-150 hover:text-fog ${
                withDisconnected ? "text-magenta" : "text-dusk"
              }`}
            >
              {withDisconnected
                ? "Hide disconnected"
                : `Show ${disconnected.length} disconnected`}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="cursor-pointer font-mono text-[10.5px] uppercase tracking-[1px] text-magenta transition-colors duration-150 hover:text-fog"
          >
            {/* "Collapse", not "Hide" — the control beside it hides something
                else, and two Hides in one header is a coin toss. */}
            {open ? "Collapse" : `View all ${rows.length}`}
          </button>
        </span>
      }
      bodyClassName={open ? "px-0 py-0" : "px-4 py-3"}
    >
      {!open ? (
        <p className="text-[12.5px] text-dusk">
          Every connected creator in one table, sortable by any column — or compared
          against the previous year or period, with growth.
          {disconnected.length
            ? ` ${disconnected.length} disconnected ${
                disconnected.length === 1 ? "client is" : "clients are"
              } kept for their history and left out of the totals.`
            : ""}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3 px-4 py-3.5">
            <CompareSelect windows={windows} value={compare} onChange={onCompare} />
            {mode ? (
              <Field label="Metric" className="w-[180px]">
                <SelectInput
                  value={metric}
                  onChange={(e) => setMetric(e.target.value as GrowthMetric)}
                >
                  {GROWTH_METRICS.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))}
                </SelectInput>
              </Field>
            ) : null}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr>
                  {columns.map((col) => {
                    const active = sort.key === col.key;
                    return (
                      <TableHead
                        key={col.key}
                        align={col.align}
                        ariaSort={
                          active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"
                        }
                      >
                        <button
                          type="button"
                          onClick={() => toggle(col.key)}
                          className={`cursor-pointer font-mono uppercase tracking-[0.8px] transition-colors duration-150 hover:text-fog ${
                            active ? "text-magenta" : "text-dusk"
                          }`}
                        >
                          {col.label}
                          <span aria-hidden className="ml-1">
                            {active ? (sort.dir === "asc" ? "↑" : "↓") : "↕"}
                          </span>
                        </button>
                      </TableHead>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {sorted.map(({ row, growth }) => (
                  <tr key={row.realmId} className="hover:bg-white/[0.02]">
                    <TableCell align="left">
                      <button
                        type="button"
                        onClick={() => onOpen(row.realmId)}
                        className="cursor-pointer text-left font-body text-[13px] text-fog transition-colors duration-150 hover:text-magenta"
                      >
                        {row.displayName}
                      </button>
                      {row.connection === "disabled" ? (
                        <span className="ml-2 font-mono text-[10px] uppercase tracking-[1px] text-faint">
                          disconnected
                        </span>
                      ) : null}
                    </TableCell>
                    {mode ? (
                      <GrowthCells growth={growth} metric={metric} />
                    ) : row.data ? (
                      <TotalCells totals={row.data} />
                    ) : (
                      <BlankCells />
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {mode && windows ? (
            <div className="px-4 pb-4">
              <GrowthNote windows={windows} mode={mode} metric={metric} />
            </div>
          ) : null}
        </>
      )}
    </Panel>
  );
}

/** Before, after, and the move between them — for one creator, one metric. */
function GrowthCells({ growth, metric }: { growth: Growth | null; metric: GrowthMetric }) {
  const show = (v: number | null | undefined) =>
    v == null ? "—" : metric === "margin" ? pct(v) : usd(v);
  // Same rule as the benchmark differences: spend going up isn't a finding on
  // its own, so expenses don't get a good/bad colour.
  const tone = (v: number) =>
    metric === "expenses" ? "text-mist" : v >= 0 ? "text-teal" : "text-danger";
  return (
    <>
      <TableCell>
        <span className="text-mist">{show(growth?.before)}</span>
      </TableCell>
      <TableCell>{show(growth?.after)}</TableCell>
      <TableCell>
        {growth?.growth == null ? (
          <span className="text-faint">—</span>
        ) : (
          <span className={tone(growth.growth)}>
            {metric === "margin" ? signedPts(growth.growth) : signedUsd(growth.growth)}
          </span>
        )}
      </TableCell>
      {metric === "margin" ? null : (
        <TableCell>
          {growth?.growthPct == null ? (
            <span className="text-faint">—</span>
          ) : (
            <span className={tone(growth.growthPct)}>{signedPct(growth.growthPct)}</span>
          )}
        </TableCell>
      )}
    </>
  );
}

/**
 * What the comparison actually compared. On screen rather than in a tooltip:
 * the trimmed open month in particular changes what "this year" means, and
 * a reader who doesn't know that reads every number in the table wrong.
 */
function GrowthNote({
  windows,
  mode,
  metric,
}: {
  windows: NonNullable<FinancesPayload["comparison"]>;
  mode: CompareKey;
  metric: GrowthMetric;
}) {
  const now = windowLabel(windows.current);
  const then = windowLabel(windows[mode]);
  return (
    <Note>
      {windows.openMonth ? (
        <>
          {monthLabel(windows.openMonth)} is still open, so the comparison stops at the
          last closed month on both sides — {now} against {then}. A month and a day set
          against a full one would read as every creator shrinking.{" "}
        </>
      ) : windows.inProgress ? (
        <>
          {now} is still open, so this sets a month in progress against a finished one —
          growth reads low until it closes.{" "}
        </>
      ) : null}
      Growth is left blank where either side shows no income: that&rsquo;s nearly always
      books that aren&rsquo;t in QuickBooks yet, and a $0 starting point would put them at
      the top of every growth sort. Blanks sink to the bottom either way.{" "}
      {metric === "margin"
        ? "Margin moves in points, so there's no percentage column."
        : "Growth % is dropped where the starting figure isn't positive — a percentage of a loss means nothing."}{" "}
      A dash in the {then} column means those months are older than the history we keep.
      {windows.offCalendar ? (
        <>
          {" "}
          {windows.offCalendar === 1
            ? "One creator is"
            : `${windows.offCalendar} creators are`}{" "}
          on a non-calendar fiscal year and {windows.offCalendar === 1 ? "is" : "are"}{" "}
          compared over their own fiscal months, so the headers are approximate for them.
        </>
      ) : null}
    </Note>
  );
}

/**
 * The comparison picker both tabs share. Each option names its months — "the
 * previous period" of eleven months of YTD is Feb–Dec of last year, which
 * nobody guesses from the words alone.
 */
function CompareSelect({
  windows,
  value,
  onChange,
}: {
  windows: ComparisonWindows | null;
  value: CompareMode;
  onChange: (mode: CompareMode) => void;
}) {
  return (
    <Field label="Compare to" className="w-[260px]">
      <SelectInput
        value={windows ? value : "off"}
        disabled={!windows}
        onChange={(e) => onChange(e.target.value as CompareMode)}
      >
        <option value="off">{windows ? "Off" : "Off — nothing before all time"}</option>
        {windows
          ? COMPARE_KEYS.map((key) => (
              <option key={key} value={key}>
                {COMPARE_LABELS[key]} · {windowLabel(windows[key])}
              </option>
            ))
          : null}
      </SelectInput>
    </Field>
  );
}

type CompareLine = {
  label: string;
  get: (t: ProfitAndLossTotals) => number | null;
  /** Good/bad colouring. Off for costs — see GrowthCells. */
  tone: boolean;
  total?: boolean;
  /** A ratio: shown as a percentage, moved in points, no growth %. */
  ratio?: boolean;
};

/**
 * One creator's P&L in two windows — the per-creator half of the comparison,
 * laid out as QuickBooks' comparison report is: before, after, growth, growth %.
 *
 * Its own panel rather than a sub-line on the tiles above, because the tiles
 * show the period as selected and this shows it as COMPARED, which stops at
 * the last closed month. A tile reading $500,000 with "+18%" beneath it,
 * where the 18% was measured over a different eleven months, is two numbers
 * that look like one.
 */
function CreatorComparison({ row, mode }: { row: CreatorFinanceRow; mode: CompareKey }) {
  const c = row.comparison;
  if (!c) return null;
  const w = c.windows;
  const now = windowLabel(w.current);
  const then = windowLabel(w[mode]);
  const a = c[mode];
  const b = c.current;
  const title = `${now} vs. ${then}`;

  if (!a || !b) {
    return (
      <Panel title={title}>
        <p className="text-[13.5px] leading-relaxed text-mist">
          {!b
            ? `This creator's last sync doesn't reach the end of ${now} yet — sync them and the comparison fills in.`
            : `${then} is older than the history we keep, so there's nothing to set this period against.`}
        </p>
      </Panel>
    );
  }

  // Same rule as the table: a side with no income is books not entered, not a
  // collapse, so the moves are withheld rather than shown as ±100%.
  const missing = a.income === 0 ? then : b.income === 0 ? now : null;
  const either = (f: (t: ProfitAndLossTotals) => number) => f(a) !== 0 || f(b) !== 0;

  const lines: CompareLine[] = [
    { label: "Income", get: (t) => t.income, tone: true },
    ...(either((t) => t.costOfGoodsSold)
      ? [
          { label: "Cost of goods sold", get: (t: ProfitAndLossTotals) => t.costOfGoodsSold, tone: false },
          { label: "Gross profit", get: (t: ProfitAndLossTotals) => t.grossProfit, tone: true, total: true },
        ]
      : []),
    { label: "Operating expenses", get: (t) => t.expenses, tone: false },
    { label: "Net operating profit", get: (t) => t.netOperatingIncome, tone: true, total: true },
    ...(either((t) => t.otherIncome)
      ? [{ label: "Other income", get: (t: ProfitAndLossTotals) => t.otherIncome, tone: true }]
      : []),
    ...(either((t) => t.otherExpenses)
      ? [{ label: "Other expenses", get: (t: ProfitAndLossTotals) => t.otherExpenses, tone: false }]
      : []),
    { label: "Net profit", get: (t) => t.netIncome, tone: true, total: true },
    { label: "Operating margin", get: operatingMargin, tone: true, ratio: true },
    { label: "Net margin", get: netMargin, tone: true, ratio: true },
  ];

  return (
    <Panel title={title} bodyClassName="px-0 py-0">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-[13px]">
          <thead>
            <tr>
              <TableHead align="left">{COMPARE_LABELS[mode]}</TableHead>
              <TableHead>{then}</TableHead>
              <TableHead>{now}</TableHead>
              <TableHead>Growth</TableHead>
              <TableHead>Growth %</TableHead>
            </tr>
          </thead>
          <tbody>
            {lines.map((line) => {
              const before = line.get(a);
              const after = line.get(b);
              const growth =
                missing || before === null || after === null ? null : after - before;
              const growthPct =
                growth === null || line.ratio || before === null || before <= 0
                  ? null
                  : growth / before;
              const show = (v: number | null) =>
                v === null ? "—" : line.ratio ? pct(v) : usd(v);
              const tone = (v: number) =>
                !line.tone ? "text-mist" : v >= 0 ? "text-teal" : "text-danger";
              return (
                <tr
                  key={line.label}
                  className={line.ratio && line.label === "Operating margin" ? "border-t-2 border-edge-mid" : ""}
                >
                  <TableCell align="left">
                    <span
                      className={`font-body ${
                        line.total ? "font-semibold text-fog" : "text-mist"
                      }`}
                    >
                      {line.label}
                    </span>
                  </TableCell>
                  <TableCell>
                    <span className="text-mist">{show(before)}</span>
                  </TableCell>
                  <TableCell>
                    <span className={line.total ? "text-fog" : ""}>{show(after)}</span>
                  </TableCell>
                  <TableCell>
                    {growth === null ? (
                      <span className="text-faint">—</span>
                    ) : (
                      <span className={tone(growth)}>
                        {line.ratio ? signedPts(growth) : signedUsd(growth)}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    {growthPct === null ? (
                      <span className="text-faint">—</span>
                    ) : (
                      <span className={tone(growthPct)}>{signedPct(growthPct)}</span>
                    )}
                  </TableCell>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="px-4 pb-4">
        {missing ? (
          <Note className="text-ember">
            No income in {missing}, so growth is left blank — that&rsquo;s nearly always
            books that aren&rsquo;t in QuickBooks yet, and against a $0 every line would
            read as ±100%.
          </Note>
        ) : null}
        <Note>
          {w.openMonth ? (
            <>
              {monthLabel(w.openMonth)} is still open, so both sides stop at the last
              closed month — which is why {now} here can differ from the tiles above.{" "}
            </>
          ) : w.inProgress ? (
            <>
              {now} is still open, so this sets a month in progress against a finished
              one — growth reads low until it closes.{" "}
            </>
          ) : null}
          Growth % is left out where the starting figure isn&rsquo;t positive, and margins
          move in points rather than percent.
        </Note>
      </div>
    </Panel>
  );
}

/** The five figure columns, for a creator we have no readable books for. */
function BlankCells() {
  return (
    <>
      {["income", "expenses", "netop", "net", "margin"].map((key) => (
        <TableCell key={key}>—</TableCell>
      ))}
    </>
  );
}

const expensesOf = (t: ProfitAndLossTotals) => t.expenses + t.costOfGoodsSold;

function DiffCells({
  row,
  benchmark,
}: {
  row: ProfitAndLossTotals;
  /** Average or median — whichever row this one sits under. */
  benchmark: ProfitAndLossTotals;
}) {
  return (
    <>
      <DiffCell value={row.income - benchmark.income} base={benchmark.income} />
      <DiffCell
        value={expensesOf(row) - expensesOf(benchmark)}
        base={expensesOf(benchmark)}
        tone={false}
      />
      <DiffCell
        value={row.netOperatingIncome - benchmark.netOperatingIncome}
        base={benchmark.netOperatingIncome}
      />
      <DiffCell value={row.netIncome - benchmark.netIncome} base={benchmark.netIncome} />
      <TableCell>{marginDelta(row, benchmark)}</TableCell>
    </>
  );
}

/**
 * One delta, with its size relative to the average beside it.
 *
 * The relative figure is dropped when the average isn't positive: "+240% of
 * −$4,000" is a sentence with no meaning, and a firm-wide average net loss is
 * exactly the moment nobody should be squinting at a percentage.
 */
function DiffCell({
  value,
  base,
  tone = true,
}: {
  value: MoneyCents;
  base: MoneyCents;
  tone?: boolean;
}) {
  const rel = base > 0 ? value / base : null;
  return (
    <TableCell>
      <span className={!tone ? "text-mist" : value >= 0 ? "text-teal" : "text-danger"}>
        {signedUsd(value)}
      </span>
      {rel !== null ? (
        <span className="ml-1.5 text-[10.5px] text-faint">{signedPct(rel)}</span>
      ) : null}
    </TableCell>
  );
}

/** A delta reads as a sign, not as accounting parentheses. */
const signedUsd = (cents: MoneyCents) =>
  cents === 0 ? usd(0) : (cents < 0 ? "−" : "+") + usd(Math.abs(cents));

const signedPct = (v: number) => (v < 0 ? "−" : "+") + pct(Math.abs(v), 0);

/** A move between two ratios, in percentage points. */
const signedPts = (ratioDelta: number) => {
  const points = ratioDelta * 100;
  return (points < 0 ? "−" : "+") + Math.abs(points).toFixed(1) + " pts";
};

/** Margin is a ratio, so the gap between two of them is points, not dollars. */
function marginDelta(row: ProfitAndLossTotals, benchmark: ProfitAndLossTotals) {
  const a = netMargin(row);
  const b = netMargin(benchmark);
  if (a === null || b === null) return "—";
  const points = (a - b) * 100;
  return (
    <span className={points >= 0 ? "text-teal" : "text-danger"}>
      {(points < 0 ? "−" : "+") + Math.abs(points).toFixed(1)} pts
    </span>
  );
}

/**
 * Connection health and data freshness read as one line but come from two
 * independent fields — the row that forces that split is a broken connection
 * still showing last night's perfectly good numbers.
 */
function StatusCell({ row }: { row: CreatorFinanceRow }) {
  if (row.connection === "disabled") return <Chip tone="mute">Disconnected</Chip>;
  if (row.connection === "reconnect-required") {
    return (
      <span className="flex items-center gap-2">
        <Chip tone="neg">Reconnect</Chip>
        {row.data ? <span className="text-[11px] text-dusk">last-good figures</span> : null}
      </span>
    );
  }
  if (row.dataStatus === "never") return <Chip tone="mute">First sync pending</Chip>;
  if (row.dataStatus === "error") return <Chip tone="warn">Sync failed</Chip>;
  if (row.stale) return <Chip tone="warn">Stale</Chip>;
  if (row.dataStatus === "empty") return <Chip tone="mute">No activity</Chip>;
  return <Chip tone="pos">Synced</Chip>;
}

function Callout({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-[14px] border border-ember/40 bg-ember/[0.07] px-4 py-3 text-[13px] text-ember">
      {children}
    </p>
  );
}

function marginLabel(totals: ProfitAndLossTotals): string | null {
  const margin = netMargin(totals);
  return margin === null ? null : pct(margin);
}

/* ──────────────────────── per-creator ──────────────────────── */

function CreatorDetail({
  rows,
  selected,
  windows,
  compare,
  onCompare,
  onSelect,
  onSync,
  onDisconnect,
  busy,
}: {
  rows: CreatorFinanceRow[];
  selected: CreatorFinanceRow | null;
  /** Calendar windows — the picker's fallback until a creator is chosen. */
  windows: FinancesPayload["comparison"];
  compare: CompareMode;
  onCompare: (mode: CompareMode) => void;
  onSelect: (realmId: string) => void;
  onSync: (realmId: string) => void;
  onDisconnect: (row: CreatorFinanceRow) => void;
  busy: string | null;
}) {
  const options = useMemo(() => creatorOptions(rows), [rows]);

  // The picker stays on screen with nothing selected — which is how the
  // dashboard now opens. Returning early instead left this tab with an empty
  // state and no control on it to leave that state by.
  const d = selected?.data ?? null;
  const syncing = !!selected && busy === selected.realmId;
  const disconnecting = !!selected && busy === `disconnect:${selected.realmId}`;
  // The creator's own windows once one is picked: a July fiscal year compares
  // July–June, and the picker should say so rather than print the calendar.
  const ownWindows = selected?.comparison?.windows ?? windows;
  const mode: CompareKey | null = compare !== "off" && windows ? compare : null;

  /**
   * Net OPERATING profit, not net profit: the two lines above it are income and
   * operating expenses, so plotting the bottom line here drew a third line that
   * didn't relate to either — the visible gap was tax and owner draw, with
   * nothing on the chart to say so. This one is income − expenses, drawn.
   */
  const series: Series[] = d
    ? [
        { key: "cf-income", label: "Income", color: COLORS.income, kind: "line", values: d.monthly.income.map((c) => c / 100) },
        { key: "cf-expenses", label: "Expenses", color: COLORS.expenses, kind: "line", values: d.monthly.expenses.map((c) => c / 100) },
        { key: "cf-net", label: "Net operating profit", color: COLORS.net, kind: "line", values: d.monthly.netOperatingIncome.map((c) => c / 100) },
      ]
    : [];

  const {
    personalLines,
    cogsLines,
    operatingLines,
    otherLines,
    personalTotal,
    cogsTotal,
    operatingTotal,
    otherTotal,
  } = splitCosts(d?.expenseLines ?? []);
  const revenueTotal = d ? d.income + d.otherIncome : 0;
  const hasCogs = cogsLines.length > 0;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-3">
          <SearchSelect
            label="Creator"
            className="w-[280px]"
            value={selected?.realmId ?? ""}
            onChange={onSelect}
            options={options}
            placeholder="Search creators…"
            emptyLabel="No creator by that name."
          />
          <CompareSelect windows={ownWindows} value={compare} onChange={onCompare} />
        </div>
        {selected ? (
          <div className="flex items-center gap-3">
            <span className="text-[11.5px] text-dusk">
              {selected.lastSyncedAt ? (
                <>
                  Last synced{" "}
                  <time dateTime={selected.lastSyncedAt} suppressHydrationWarning>
                    {new Date(selected.lastSyncedAt).toLocaleString()}
                  </time>
                </>
              ) : (
                "Never synced"
              )}
            </span>
            <button
              onClick={() => onSync(selected.realmId)}
              disabled={syncing || disconnecting}
              className="cursor-pointer rounded-full border border-white/15 px-3 py-1 font-mono text-[11px] uppercase tracking-[1px] text-mist transition-colors duration-150 hover:border-mist hover:text-fog disabled:cursor-default disabled:opacity-40"
            >
              {syncing ? "Syncing…" : "Sync now"}
            </button>
            {/* Nothing left to hand back once it's already disconnected. */}
            {selected.connection === "disabled" ? null : (
              <button
                onClick={() => onDisconnect(selected)}
                disabled={syncing || disconnecting}
                className="cursor-pointer font-mono text-[10.5px] uppercase tracking-[1px] text-dusk transition-colors duration-150 hover:text-danger disabled:cursor-default disabled:opacity-40"
              >
                {disconnecting ? "Disconnecting…" : "Disconnect"}
              </button>
            )}
          </div>
        ) : null}
      </div>

      {!selected ? (
        <Panel title="Pick a creator">
          <p className="text-[13.5px] leading-relaxed text-mist">
            Search for one above to see their profit &amp; loss — revenue streams,
            expense categories, month by month. The all-creators tab opens a
            breakdown straight from its table, too.
          </p>
        </Panel>
      ) : selected.connection !== "connected" || !d ? (
        <Callout>
          {selected.connectionMessage || selected.dataMessage || "No figures for this client yet."}
        </Callout>
      ) : null}

      {d ? (
        <>
          <KpiRow cols={4}>
            <Kpi label="Total income" value={usd(d.income)} />
            {/* Every dollar out, COGS included — so it deliberately doesn't
                match "Total operating" below. Says so when the gap exists. */}
            <Kpi
              label="Total expenses"
              value={usd(d.expenses + d.costOfGoodsSold)}
              sub={d.costOfGoodsSold !== 0 ? `incl. ${usd(d.costOfGoodsSold)} cost of sales` : undefined}
            />
            <OperatingProfitKpi totals={d} />
            <Kpi
              label="Net profit"
              value={usd(d.netIncome)}
              tone={d.netIncome >= 0 ? "pos" : "neg"}
              sub={marginLabel(d)}
            />
          </KpiRow>

          <OperatingMarginMeter totals={d} />

          {mode && selected ? <CreatorComparison row={selected} mode={mode} /> : null}

          {d.months.length > 1 ? (
            <Panel title="Month by month">
              <ChartLegend series={series} />
              <LineChart
                series={series}
                xLabel={(i) => monthShortLabel(d.months[i] ?? "")}
                labelForIndex={(i) => monthLabel(d.months[i] ?? "")}
                height={260}
              />
            </Panel>
          ) : null}

          <div className="grid gap-5 lg:grid-cols-2">
            <Ledger
              title="Revenue streams"
              items={d.revenueStreams}
              total={revenueTotal}
              totalLabel={hasCogs ? "Total revenue" : "Total"}
              color={COLORS.income}
              note={
                hasCogs
                  ? "Each client's own account names, kept verbatim — QuickBooks has no category that tells AdSense apart from a brand deal, so the raw names are the answer here. Cost of sales is netted off below, against the revenue that produced it."
                  : "Each client's own account names, kept verbatim — QuickBooks has no category that tells AdSense apart from a brand deal, so the raw names are the answer here."
              }
              secondary={
                hasCogs
                  ? [
                      {
                        title: "Cost of goods sold",
                        items: cogsLines,
                        total: cogsTotal,
                        totalLabel: "Total cost of sales",
                        color: COLORS.expenses,
                      },
                    ]
                  : []
              }
              closing={
                hasCogs
                  ? {
                      label: "Gross profit",
                      value: usd(revenueTotal - cogsTotal),
                      tone: revenueTotal - cogsTotal >= 0 ? "pos" : "neg",
                    }
                  : null
              }
            />
            <Ledger
              title="Operating expenses"
              items={operatingLines}
              total={operatingTotal}
              totalLabel="Total operating"
              color={COLORS.expenses}
              note={
                hasCogs
                  ? "This list is QuickBooks' Expenses section only, so percentages are of operating spend and a figure here is a share of what the business spends to run itself. Cost of sales is netted against revenue in the panel opposite; everything QuickBooks files below Net Operating Income — tax, interest — is listed separately below, as is personal spending. Map an account to “Personal (non-operating)” on the mapping tab to move it to that list. All four together reconcile against net profit."
                  : "This list is QuickBooks' Expenses section only, so a figure here is a share of what the business spends to run itself. Everything QuickBooks files below Net Operating Income — tax, interest — is listed separately below, as is personal spending. Map an account to “Personal (non-operating)” on the mapping tab to move it to that list. The lists together reconcile against net profit."
              }
              secondary={[
                {
                  title: "Below the line (non-operating)",
                  items: otherLines,
                  total: otherTotal,
                  totalLabel: "Total non-operating",
                  color: CHART.baseline,
                },
                {
                  title: "Personal (non-operating)",
                  items: personalLines,
                  total: personalTotal,
                  totalLabel: "Total personal",
                  color: CHART.baseline,
                },
              ]}
            />
          </div>

          <Panel title="Profit &amp; loss">
            <LineRow label="Income" value={usd(d.income)} />
            {d.costOfGoodsSold !== 0 ? (
              <>
                <LineRow label="Cost of goods sold" value={usd(d.costOfGoodsSold)} />
                <LineRow label="Gross profit" value={usd(d.grossProfit)} total />
              </>
            ) : null}
            <LineRow label="Operating expenses" value={usd(d.expenses)} />
            <LineRow
              label="Net operating profit"
              value={usd(d.netOperatingIncome)}
              tone={d.netOperatingIncome >= 0 ? "pos" : "neg"}
              total
            />
            {d.otherIncome !== 0 ? <LineRow label="Other income" value={usd(d.otherIncome)} /> : null}
            {d.otherExpenses !== 0 ? (
              <LineRow label="Other expenses" value={usd(d.otherExpenses)} />
            ) : null}
            <LineRow
              label="Net profit"
              value={usd(d.netIncome)}
              tone={d.netIncome >= 0 ? "pos" : "neg"}
              total
              size="lg"
              display
            />
          </Panel>

          {d.warnings.length ? (
            <Panel title="Worth a look">
              {d.warnings.map((w) => (
                <LineRow key={w} label={w} value="" size="sm" />
              ))}
              <Note>
                These are places our reading of the report disagrees with QuickBooks&rsquo; own
                figures. Headline numbers always follow QuickBooks, so what&rsquo;s above still
                matches the client&rsquo;s books — but a persistent warning is worth chasing.
              </Note>
            </Panel>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** One proportion-bar list — Ledger renders one or two of these. */
function LedgerRows({
  items,
  total,
  color,
}: {
  items: LineItem[];
  total: number;
  color: string;
}) {
  const scale = Math.max(...items.map((i) => Math.abs(i.total)), 1);
  return (
    <div className="flex flex-col gap-2.5">
      {items.map((item) => {
        const share = total === 0 ? 0 : item.total / total;
        return (
          <div key={`${item.accountId ?? item.name}`}>
            <div className="flex items-baseline justify-between gap-3 text-[13px]">
              <span className="min-w-0 truncate text-muted" title={item.name}>
                {item.name}
              </span>
              <span className="flex-none font-mono tabular-nums text-mist">
                {usd(item.total)}
                <span className="ml-2 text-[11px] text-faint">
                  {total === 0 ? "—" : pct(share, 0)}
                </span>
              </span>
            </div>
            <div className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full transition-[width] duration-500 ease-out"
                style={{
                  width: `${Math.min(100, (Math.abs(item.total) / scale) * 100)}%`,
                  background: color,
                  opacity: item.total < 0 ? 0.4 : 1,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** An appended, visually quieter list — cost of sales, below-the-line, personal spend. */
type LedgerBlock = {
  title: string;
  items: LineItem[];
  total: number;
  totalLabel: string;
  color: string;
};

/** A ledger with proportion bars — the categorical read the chart kit has no primitive for. */
function Ledger({
  title,
  items,
  total,
  color,
  note,
  totalLabel = "Total",
  secondary,
  closing,
}: {
  title: string;
  items: LineItem[];
  total: number;
  color: string;
  note: string;
  totalLabel?: string;
  /**
   * Appended lists, in order. Plural because the expense side has two of them
   * now — Other Expenses and Personal are both below the line, and rolling them
   * into one list would put the client's tax bill under a heading that says
   * "personal".
   */
  secondary?: LedgerBlock[];
  /**
   * The figure the two lists above resolve to — gross profit, under revenue
   * less cost of sales. Sized `lg` because on a client call it's the number
   * the conversation is actually about.
   */
  closing?: {
    label: string;
    value: string;
    tone?: "pos" | "neg";
  } | null;
}) {
  return (
    <Panel title={title}>
      {items.length ? (
        <>
          <LedgerRows items={items} total={total} color={color} />
          <LineRow label={totalLabel} value={usd(total)} total />
        </>
      ) : (
        <p className="text-[13px] text-dusk">Nothing in this period.</p>
      )}
      {(secondary ?? [])
        .filter((block) => block.items.length)
        .map((block) => (
          <div key={block.title} className="mt-5 border-t border-edge pt-4">
            <Mono className="mb-3 block text-dusk">{block.title}</Mono>
            <LedgerRows items={block.items} total={block.total} color={block.color} />
            <LineRow label={block.totalLabel} value={usd(block.total)} total />
          </div>
        ))}
      {closing ? (
        <LineRow
          label={closing.label}
          value={closing.value}
          tone={closing.tone ?? "plain"}
          total
          size="lg"
          display
        />
      ) : null}
      <Note>{note}</Note>
    </Panel>
  );
}

/* ──────────────────────────── mapping ──────────────────────────── */

type MappedAccount = AccountMeta & {
  side: "income" | "expense";
  category: CategoryKey;
  pinned: boolean;
};

/**
 * The category map, per client.
 *
 * Necessary rather than optional: QuickBooks files AdSense, sponsorships,
 * integrations and affiliate income under the same one or two income subtypes,
 * so without this the aggregate's income breakdown collapses into one
 * meaningless bar. Expenses mostly sort themselves out from their subtypes.
 *
 * Roughly ten accounts per new client, once.
 */
function Mapping({
  rows,
  realmId,
  onSelect,
  onSaved,
}: {
  rows: CreatorFinanceRow[];
  /** The dashboard-wide selection — this tab does NOT hold its own. See below. */
  realmId: string;
  onSelect: (realmId: string) => void;
  onSaved: () => void;
}) {
  const options = useMemo(() => creatorOptions(rows), [rows]);

  return (
    <div className="flex flex-col gap-5">
      <SearchSelect
        label="Client"
        className="w-[280px]"
        value={realmId}
        onChange={onSelect}
        options={options}
        placeholder="Search clients…"
        emptyLabel="No client by that name."
      />

      {/* Keyed on realmId so switching client remounts with empty state. That's
          why the table below never has to reset anything in an effect — the
          "loading" state is simply "mounted but nothing has arrived yet". */}
      {realmId ? (
        <AccountTable key={realmId} realmId={realmId} onSaved={onSaved} />
      ) : (
        <Panel title="Pick a client">
          <p className="text-[13.5px] leading-relaxed text-mist">
            Search for one above to see their chart of accounts. Only connected
            clients are listed — the account list is read live from QuickBooks, so
            a company whose books have been handed back can&rsquo;t be mapped.
          </p>
        </Panel>
      )}

      <Note>
        Mapping a revenue account here is what makes the aggregate income breakdown mean
        anything — QuickBooks files AdSense, sponsorships and merch under the same one or
        two subtypes, so it genuinely can&rsquo;t tell them apart. Expenses mostly sort
        themselves out. Changes show up on the other tabs straight away — a sync is only
        needed for new figures, not for a new mapping.
      </Note>
    </div>
  );
}

function AccountTable({ realmId, onSaved }: { realmId: string; onSaved: () => void }) {
  const [accounts, setAccounts] = useState<MappedAccount[] | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/portal/quickbooks/connections/${realmId}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (!data?.ok) throw new Error(data?.message);
        setAccounts(data.accounts as MappedAccount[]);
      })
      .catch(() => {
        if (!cancelled) setError("Couldn't load this client's chart of accounts.");
      });
    return () => {
      cancelled = true;
    };
  }, [realmId]);

  const save = async (account: MappedAccount, category: CategoryKey) => {
    setSaving(account.id);
    setError("");
    try {
      const res = await fetch("/api/portal/quickbooks/overrides", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: "account", realmId, accountId: account.id, category }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) throw new Error(data?.message);
      setAccounts(
        (prev) =>
          prev?.map((a) => (a.id === account.id ? { ...a, category, pinned: true } : a)) ?? prev,
      );
      // The figures on the other two tabs were resolved with the OLD map, so
      // refetch them. Cheap — a snapshot read, not a QuickBooks call.
      onSaved();
    } catch {
      setError("Couldn't save that mapping — try again.");
    } finally {
      setSaving(null);
    }
  };

  // Unmapped first: that's the queue, and it's what a newly connected client
  // arrives with.
  const sorted = useMemo(() => {
    if (!accounts) return [];
    return [...accounts].sort((a, b) => {
      const aLoose = a.category === "uncategorized" ? 0 : 1;
      const bLoose = b.category === "uncategorized" ? 0 : 1;
      if (aLoose !== bLoose) return aLoose - bLoose;
      if (a.side !== b.side) return a.side === "income" ? -1 : 1;
      return a.fullyQualifiedName.localeCompare(b.fullyQualifiedName);
    });
  }, [accounts]);

  const unmapped = sorted.filter((a) => a.category === "uncategorized").length;
  // Derived, not stored: "mounted and nothing has arrived" is exactly loading.
  const loading = accounts === null && !error;

  return (
    <>
      {error ? <p className="text-[12.5px] text-danger">{error}</p> : null}

      <Panel
        title="Accounts"
        action={
          accounts ? (
            unmapped ? (
              <Chip tone="warn">{unmapped} unmapped</Chip>
            ) : (
              <Chip tone="pos">All mapped</Chip>
            )
          ) : null
        }
        bodyClassName="px-0 py-0"
      >
        {loading ? (
          <p className="px-4 py-8 text-center text-[13px] text-dusk">Loading…</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] border-collapse text-[13px]">
              <thead>
                <tr>
                  <TableHead align="left">Account</TableHead>
                  <TableHead align="left">QuickBooks subtype</TableHead>
                  <TableHead align="left">Category</TableHead>
                </tr>
              </thead>
              <tbody>
                {sorted.map((account) => (
                  <tr key={account.id} className="transition-colors duration-150 hover:bg-white/[0.03]">
                    <TableCell align="left">
                      <span className="font-body text-fog">{account.fullyQualifiedName}</span>
                      {account.pinned ? (
                        <span className="ml-2 font-mono text-[9.5px] uppercase tracking-[1px] text-magenta">
                          pinned
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell align="left">
                      <span className="text-dusk">{account.subType ?? "—"}</span>
                    </TableCell>
                    <TableCell align="left">
                      <SelectInput
                        value={account.category}
                        disabled={saving === account.id}
                        onChange={(e) => save(account, e.target.value as CategoryKey)}
                        className="w-[210px]"
                      >
                        {categoriesForSide(account.side).map((key) => (
                          <option key={key} value={key}>
                            {CATEGORY_LABELS[key]}
                          </option>
                        ))}
                      </SelectInput>
                    </TableCell>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}
