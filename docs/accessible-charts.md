# Accessible chart summaries (#449)

Farmer and carbon charts on GoGreen must not rely on shape or colour alone.
Every chart has a text summary and a data table that use the same labels,
units, and selected filters.

## Shared chart components

`frontend/src/components/charts/` holds the shared pieces:

| File | Purpose |
| --- | --- |
| `AccessibleChart.jsx` | Chart shell: title, period, text summary, legend, chart area, data table, and filter slot. |
| `ChartLegend.jsx` | Shows a marker symbol and text label for every series, so colour is not the only identifier. |
| `ChartDataTable.jsx` | Accessible table with a caption, column headers, and row headers for the first column. |
| `ChartPatternDefs.jsx` | Distinct SVG bar patterns (dots, diagonal stripes, horizontal stripes, crosshatch). |
| `chartStyles.js` | Shared colours, markers, patterns, number formatting, and trend helpers. |

The SVG chart area is hidden from assistive technology (`aria-hidden="true"`).
The text summary and data table expose the same values, labels, and units.

## Farm insights page (`/insights`)

The farmer **Insights** page shows three charts:

### Listing performance

- **Data:** `GET /api/listing-report?from=YYYY-MM-DD&to=YYYY-MM-DD`.
- **Series:** Impressions, Views, Cart additions, Completed orders.
- **Filter:** From and To dates (UTC calendar days). The selected range is kept
  while the summary, legend, chart, and table update.
- **Summary:** States the period, totals, the share of cart additions that
  became completed orders, and the top listing by completed orders.
- **Table:** One row per listing with all four metrics and a total row.

### Sales trend

- **Data:** `GET /api/analytics/farmer` (monthly revenue and paid orders).
- **Series:** Revenue (XLM, left axis, patterned bars) and Paid orders (count,
  right axis, dashed line with triangle markers).
- **Filter:** 3M / 6M period buttons. The summary and table update with the
  selected period.
- **Summary:** States total revenue, paid orders, monthly revenue trend, and
  the highest month.
- **Table:** Month, revenue in XLM, and paid orders.

### Carbon footprint

- **Data:** `GET /api/analytics/farmer/carbon`. The endpoint uses the existing
  carbon estimation utility (`backend/src/utils/carbon.js`) for each of the
  farmer's listings and returns both per-unit and current-stock estimates.
- **Series:** GoGreen estimate and Supermarket equivalent (kg CO2).
- **Filter:** Per unit / Current stock. The summary and table update with the
  selected view.
- **Summary:** States totals for the selected view, percent saved against the
  supermarket equivalent, and the highest footprint listing.
- **Table:** Listing, GoGreen estimate (kg CO2), supermarket equivalent
  (kg CO2), and savings (%).

## Product price history

`frontend/src/components/PriceHistoryChart.jsx` now shows:

- A text summary with the metric (price in XLM), the selected period (last 7
  days, last 30 days, or all available dates, with the date span), and the key
  trend (rose, fell, or stayed flat, with the low and high).
- A legend item with the marker symbol and `Price (XLM)` label.
- An accessible data table with Date and Price (XLM) columns.
- Summary and table update when the range toggle changes the fetched data.
