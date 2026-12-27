import React from 'react';
import { Helmet } from 'react-helmet-async';
import { Link } from 'react-router-dom';

const sectionStyle = { maxWidth: 760, margin: '0 auto', padding: 24, lineHeight: 1.6, color: '#25352b' };

/**
 * Method and limits of the carbon estimate (#421).
 * The version string here must match METHODOLOGY_VERSION in backend/src/utils/carbon.js.
 */
export default function CarbonMethodology() {
  return (
    <div style={sectionStyle}>
      <Helmet>
        <title>Carbon estimate method · GoGreen</title>
        <meta
          name="description"
          content="How GoGreen estimates the carbon footprint of produce, and the limits of that estimate."
        />
      </Helmet>
      <h1 style={{ color: '#2d6a4f' }}>Carbon estimate method</h1>

      <p>
        GoGreen shows an <strong>estimated</strong> carbon footprint for produce. We do not measure
        emissions. We calculate them from a small set of factors. Read this page before you compare
        two products, or before you use a figure anywhere else.
      </p>

      <h2>Method version</h2>
      <p>
        Method <strong>1.1.0</strong>. Every order keeps the version that applied when
        the buyer placed it. If we change a factor, we raise the version. Past orders keep their old
        figures.
      </p>

      <h2>What we use</h2>
      <ol>
        <li>
          <strong>Footprint per unit.</strong> A farmer can record the footprint of one unit. If the
          farmer does not, we use a category default: vegetables 0.4, fruits 0.5, grains 0.6, dairy
          1.2, meat 5.0, eggs 1.5, other 0.8 kg CO2e per unit.
        </li>
        <li>
          <strong>Verified farm inputs.</strong> An administrator-verified production method can
          adjust the base factor, packaging adds a per-unit factor, and a verified farm transport
          distance replaces an estimated route distance. Pending or rejected inputs use defaults.
        </li>
        <li>
          <strong>Transport.</strong> Distance from the farm to the buyer, times 0.1 kg CO2e per km,
          spread over the units in the shipment.
        </li>
        <li>
          <strong>Supermarket baseline.</strong> We multiply the local estimate by 2.5 to compare
          with a typical supermarket supply chain.
        </li>
      </ol>

      <h2>What we do not know</h2>
      <p>
        An estimate shows its missing inputs. If the farm-to-buyer distance is unknown, transport is
        left out and we say so. If the farmer has no figure, we say that a category default was used.
        We never treat a missing input as zero without telling you.
      </p>

      <h2>Limits</h2>
      <ul>
        <li>The category defaults are rough averages. They are not specific to a farm or a season.</li>
        <li>Transport uses a straight-line distance in most cases. Real routes are longer.</li>
        <li>Storage and processing are not part of the estimate. Packaging is included only through the listed verified package factors.</li>
        <li>The figure is not a measured value, and it is not a certified offset.</li>
      </ul>

      <p>
        <Link to="/marketplace">Back to the marketplace</Link>
      </p>
    </div>
  );
}
