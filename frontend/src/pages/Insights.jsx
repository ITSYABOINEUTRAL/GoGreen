import React, { useEffect, useState } from 'react';
import { Helmet } from 'react-helmet-async';
import { api } from '../api/client';
import ListingPerformanceChart from '../components/charts/ListingPerformanceChart';
import SalesTrendChart from '../components/charts/SalesTrendChart';
import CarbonFootprintChart from '../components/charts/CarbonFootprintChart';

const isoDay = (date) => date.toISOString().slice(0, 10);

const s = {
  page: { maxWidth: 1000, margin: '0 auto', padding: 24 },
  title: { fontSize: 24, fontWeight: 700, color: '#2d6a4f', marginBottom: 4 },
  sub: { color: '#666', fontSize: 14, marginBottom: 20 },
};

export default function Insights() {
  const today = new Date();
  const [range, setRange] = useState({
    from: isoDay(new Date(today.getTime() - 29 * 86400000)),
    to: isoDay(today),
  });
  const [report, setReport] = useState(null);
  const [reportLoading, setReportLoading] = useState(true);
  const [reportError, setReportError] = useState(null);

  const [analytics, setAnalytics] = useState(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(true);
  const [analyticsError, setAnalyticsError] = useState(null);
  const [salesMonths, setSalesMonths] = useState('6');

  const [carbon, setCarbon] = useState(null);
  const [carbonLoading, setCarbonLoading] = useState(true);
  const [carbonError, setCarbonError] = useState(null);
  const [carbonView, setCarbonView] = useState('unit');

  useEffect(() => {
    let active = true;
    if (!range.from || !range.to || range.from > range.to) {
      setReportLoading(false);
      setReportError('From date must be on or before To date.');
      return () => { active = false; };
    }
    setReportLoading(true);
    setReportError(null);
    api.getListingReport(range)
      .then((res) => {
        if (active) setReport(res?.data ?? res);
      })
      .catch((e) => {
        if (active) setReportError(e?.message || 'Could not load listing performance.');
      })
      .finally(() => {
        if (active) setReportLoading(false);
      });
    return () => { active = false; };
  }, [range]);

  useEffect(() => {
    let active = true;
    setAnalyticsLoading(true);
    setAnalyticsError(null);
    api.getAnalytics()
      .then((res) => {
        if (active) setAnalytics(res?.data ?? res);
      })
      .catch((e) => {
        if (active) setAnalyticsError(e?.message || 'Could not load sales analytics.');
      })
      .finally(() => {
        if (active) setAnalyticsLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    setCarbonLoading(true);
    setCarbonError(null);
    if (typeof api.getCarbonSummary !== 'function') {
      setCarbonLoading(false);
      setCarbonError('Carbon summary is not available.');
      return () => { active = false; };
    }
    api.getCarbonSummary()
      .then((res) => {
        if (active) setCarbon(res?.data ?? res);
      })
      .catch((e) => {
        if (active) setCarbonError(e?.message || 'Could not load carbon footprint data.');
      })
      .finally(() => {
        if (active) setCarbonLoading(false);
      });
    return () => { active = false; };
  }, []);

  return (
    <div style={s.page}>
      <Helmet>
        <title>Farm insights – GoGreen</title>
        <meta
          name="description"
          content="Accessible listing performance, sales, and carbon footprint charts with text summaries and data tables."
        />
      </Helmet>

      <h1 style={s.title}>Farm insights</h1>
      <p style={s.sub}>
        Text summaries and data tables for your listing performance, sales, and carbon footprint.
        You can read every chart without relying on colour.
      </p>

      <ListingPerformanceChart
        report={report}
        loading={reportLoading}
        error={reportError}
        range={range}
        onRangeChange={setRange}
      />

      <SalesTrendChart
        analytics={analytics}
        loading={analyticsLoading}
        error={analyticsError}
        months={salesMonths}
        onMonthsChange={setSalesMonths}
      />

      <CarbonFootprintChart
        carbon={carbon}
        loading={carbonLoading}
        error={carbonError}
        view={carbonView}
        onViewChange={setCarbonView}
      />
    </div>
  );
}
