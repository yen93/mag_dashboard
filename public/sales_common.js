/* ============================================================================
   sales_common.js — shared logic for the Sales family of tabs.

   The old sales_overview.html carried ONE monolithic inline <script> that
   rendered 4 stacked sections (Top-Line Header, Total Sales / Enquiries,
   Conference — Overview, Conference — deeper breakdowns). Those 4 sections are
   now 4 separate tabs (sales_overview / sales_enquiries / sales_conference /
   sales_breakdowns). This file is the single source of truth for all of them:
   every render function GUARDS on the DOM it needs, so the SAME shared apply /
   loadTopline / loadAcDeals pipeline is safe to run on any Sales page and only
   paints the widgets that page actually contains.

   Each page just loads this file (after app.js) and calls initSales('<key>').
   Depends on app.js globals: initPage, currentUser, fetchJSON, renderKpis,
   renderPendingBody, metaChips, infoTip, renderSortableTable, barChart,
   lineChart, pieChart, monthLabel, fmt, fmtDate, esc, _charts.
   ============================================================================ */

/* Keep the sticky date toolbar glued below the (variable-height) topbar. */
function syncTopbarHeight() {
  var tb = document.querySelector('.topbar');
  if (tb) {
    var h = Math.round(tb.getBoundingClientRect().height);
    document.documentElement.style.setProperty('--topbar-h', h + 'px');
  }
}

function setChips(id, meta) { var el = document.getElementById(id); if (el) el.innerHTML = metaChips(meta); }

// Render a live bar section, or a "needs setup" body if pending.
function barSection(boxId, canvasId, chipsId, sec, mapLabel, mapValue, opts) {
  setChips(chipsId, sec.meta);
  if (sec.meta.status === 'pending') { renderPendingBody(boxId, sec.meta); return; }
  if (!sec.data || !sec.data.length) {
    if (_charts[canvasId]) { _charts[canvasId].destroy(); delete _charts[canvasId]; }
    var box = document.getElementById(boxId);
    if (box) box.innerHTML = '<div class="muted" style="padding:40px;text-align:center">No data in this range.</div>';
    return;
  }
  if (!document.getElementById(canvasId)) {
    if (_charts[canvasId]) { _charts[canvasId].destroy(); delete _charts[canvasId]; }
    document.getElementById(boxId).innerHTML = '<canvas id="' + canvasId + '"></canvas>';
  }
  barChart(canvasId, sec.data.map(mapLabel), sec.data.map(mapValue), opts || {});
}

// ---- date-range filtering (narrows the month-bucketed trend series) ----
// The toolbar inputs are day-level, but most of the page's filterable data is
// monthly trend arrays, so we compare on the 'YYYY-MM' month of each point.
function parseInput(id) { var el = document.getElementById(id); return el && el.value ? el.value : ''; }
function rangeMonths() {
  var from = parseInput('solFrom'), to = parseInput('solTo');
  return { fromM: from ? from.slice(0, 7) : '', toM: to ? to.slice(0, 7) : '' };
}
function monthInRange(m, fromM, toM) {
  if (!m) return false;
  if (fromM && m < fromM) return false;
  if (toM && m > toM) return false;
  return true;
}
// Return a shallow-cloned section with its data filtered to the month window
// (never mutates the cached payload). No window set → pass the section through.
function filterSection(sec, r) {
  if (!sec || !sec.data || (!r.fromM && !r.toM)) return sec;
  return { data: sec.data.filter(function (d) { return monthInRange(d.month, r.fromM, r.toM); }), meta: sec.meta };
}

/* Apply the date-range filter to every month-bucketed trend, then paint whichever
   of the 3 live sections (Top-Line charts / Sales streams / Conference) exist on
   this page. The Top-Line chart block is wrapped in an income-box guard; the other
   two renderers guard themselves (salesKpis / confKpis). */
function renderTopline(raw) {
  var r = rangeMonths();
  var data = Object.assign({}, raw, {
    incomeTrend: filterSection(raw.incomeTrend, r),
    enquiryTrend: filterSection(raw.enquiryTrend, r),
    sales: Object.assign({}, raw.sales, {
      conferenceIncomeTrend: filterSection(raw.sales && raw.sales.conferenceIncomeTrend, r),
      magExperiencesTrend: filterSection(raw.sales && raw.sales.magExperiencesTrend, r),
    }),
    conference: Object.assign({}, raw.conference, {
      dealsWonTrend: filterSection(raw.conference.dealsWonTrend, r),
      winRateTrend: filterSection(raw.conference.winRateTrend, r),
      wonRevenueTrend: filterSection(raw.conference.wonRevenueTrend, r),
      demosTrend: filterSection(raw.conference.demosTrend, r),
      directIndirectShare: filterSection(raw.conference.directIndirectShare, r),
      directIndirectLeads: filterSection(raw.conference.directIndirectLeads, r),
    }),
  });

  // ---- 1. Top-Line Header charts (Overview tab only) ----
  // Cards are rendered separately by loadCards() from /api/sales/topline-cards.
  if (document.getElementById('income-box')) {
    barSection('income-box', 'incomeCanvas', 'incChips', data.incomeTrend,
      function (d) { return monthLabel(d.month); }, function (d) { return d.value; }, { colors: '#17a673' });

    // Direct vs Indirect income is rendered by renderSplit() backed by ac_deals_ytd
    if (_lastSplit) renderSplit(_lastSplit);

    setChips('enqChips', data.enquiryTrend.meta);
    if (data.enquiryTrend.meta.status === 'pending' || !data.enquiryTrend.data.length) {
      renderPendingBody('enquiry-box', data.enquiryTrend.meta);
    } else {
      document.getElementById('enquiry-box').innerHTML = '<canvas id="enquiryCanvas"></canvas>';
      lineChart('enquiryCanvas', data.enquiryTrend.data, [
        { label: 'Bureau', key: 'bureau', color: '#3b6ef0' },
        { label: 'Tailor', key: 'tailor', color: '#f0a63b' },
      ], { xKey: 'month', xLabel: monthLabel });
    }

    // Inbound vs Outbound enquiries is rendered by renderInboundOutbound() backed by ac_deals_ytd
    if (_lastIO) renderInboundOutbound(_lastIO);
  }

  // ---- 2. Total Sales / Enquiries (Sales & Enquiries tab) ----
  renderSalesStreams(data.sales);

  // ---- 3. Conference › Overview (Conference tab) ----
  renderConferenceOverview(data.conference);
}

// Static "needs setup" scaffolding for the dev_sheet's deeper Conference groups
// (Breakdowns tab).
var DEEPER = [
  { title: 'Inbound', note: 'Inbound enquiries, direct/indirect split, demos booked & conversion — needs the AC "[SALES] Inbound Enquiry" tag and "Deal Source?" / "Inbound/ Outbound?" fields mirrored to Supabase.' },
  { title: 'Outbound', note: 'Outreach volume, replies, demos & locked-in revenue — from cold_leads_follow_up_sequence_threads / follow_up_sequence_threads and the AC "Inbound/ Outbound?" field (not fully mirrored yet).' },
  { title: 'Post Conference', note: 'Post-conference gifts sent & video-package revenue — needs the "Post conference gift sent?" custom field under Post Conference - Liv.' },
  { title: 'Paid Ads', note: 'Google Ads ROI, revenue won, deals won & enquiries — needs the Google Ads connector.' },
  { title: 'Trojan Horse — Debrief calls', note: 'Debrief-call ratios and leads generated — needs the "Debrief call organised?" field under Project Trojan Horse.' },
  { title: 'Executive X', note: 'Invite → accepted → attended ratios and revenue per season — needs the Executive X pipeline fields (dev_sheet: "need more details").' },
  { title: 'Leader X', note: 'Invitations, acceptances & revenue per season — Leader X pipeline fields (dev_sheet: "need more details").' },
  { title: 'MAG Experiences', note: 'Won deals, upsells & proposals sent in the MAG_Team_Offsite pipeline (dev_sheet: "need more details").' },
];
function renderDeeper() {
  var host = document.getElementById('deeperGrid');
  if (!host) return;
  host.innerHTML = DEEPER.map(function (d) {
    return '<div class="card col-4"><div class="card-head"><h3>' + esc(d.title) +
      '</h3><span class="chips"><span class="chip warn">needs setup</span></span></div>' +
      '<div class="needs-setup"><strong>Needs setup</strong><span>' + esc(d.note) + '</span></div></div>';
  }).join('');
}

// ---- AC Deals Table ----
var ALL_DEALS_ROWS = [];

function txt(v) { return (v === null || v === undefined || v === '') ? '—' : esc(String(v)); }

function boolPill(v, trueLabel, falseLabel) {
  if (v === true) return '<span class="pill pos">' + esc(trueLabel || 'Yes') + '</span>';
  if (v === false) return '<span class="pill muted">' + esc(falseLabel || 'No') + '</span>';
  return '—';
}

function statusPill(v) {
  if (!v) return '—';
  var s = String(v), cls = s === 'won' ? 'pos' : (s === 'lost' ? 'neg' : 'partial');
  return '<span class="pill ' + cls + '">' + esc(s) + '</span>';
}

function sourceTypePill(v) {
  if (!v) return '—';
  var s = String(v), low = s.toLowerCase(), cls, label;
  if (low.indexOf('inbound') === 0) { cls = 'pos'; label = 'Inbound'; }
  else if (low.indexOf('outbound') === 0) {
    cls = 'partial';
    label = low.indexOf('social') >= 0 ? 'Outbound · Social'
          : low.indexOf('cold') >= 0 ? 'Outbound · Cold' : 'Outbound';
  } else { cls = ''; label = s; }
  return '<span class="pill ' + cls + '" title="' + esc(s) + '">' + esc(label) + '</span>';
}

function inRange(iso, from, to) {
  if (!iso) return false;
  var d = String(iso).slice(0, 10);
  if (from && d < from) return false;
  if (to && d > to) return false;
  return true;
}

function filteredDealsRows() {
  var from = parseInput('solFrom'), to = parseInput('solTo');
  if (!from && !to) return ALL_DEALS_ROWS.slice();
  return ALL_DEALS_ROWS.filter(function (r) { return inRange(r.cdate, from, to); });
}

function renderDealsTable(rows) {
  if (!document.getElementById('acDealsRows')) return;   // table lives on the Overview tab only
  renderSortableTable('acDealsRows', rows, [
    { key: 'cdate', label: 'Created', unit: 'date' },
    { key: 'acDealId', label: 'Deal ID', render: txt },
    { key: 'title', label: 'Deal Title', render: txt },
    { key: 'pipeline', label: 'Pipeline', render: txt },
    { key: 'stage', label: 'Stage', render: txt },
    { key: 'status', label: 'Status', render: statusPill },
    { key: 'dealValue', label: 'Value', unit: 'currency' },
    { key: 'isBureau', label: 'Bureau', render: function (v) { return boolPill(v, 'Bureau', 'No'); } },
    { key: 'isTailor', label: 'Tailor', render: function (v) { return boolPill(v, 'Tailor', 'No'); } },
    { key: 'isInboundInquiry', label: 'Speaking Enquiries', render: function (v) { return boolPill(v, 'Yes', 'No'); } },
    { key: 'directOrIndirect', label: 'Deal Source', render: txt },
    { key: 'inboundOrOutbound', label: 'Inbound / Outbound', render: sourceTypePill },
  ], {
    searchPlaceholder: 'Search AC deals…',
    sortKey: 'cdate', sortDir: 'desc',
    pageSize: 10,
    emptyText: 'No AC deals found in this date range.',
    onCount: function (shown, total) {
      var el = document.getElementById('acDealsCount');
      if (el) el.textContent = shown === total ? (total + ' deals') : (shown + ' of ' + total + ' deals');
    },
  });
}

function splitFromDealsRows() {
  var rows = filteredDealsRows();
  var dVal = 0, iVal = 0;
  rows.forEach(function (r) {
    if (r.status === 'won') {
      var s = (r.directOrIndirect || '').toLowerCase();
      var val = Number(r.dealValue) || 0;
      if (s.indexOf('direct') === 0) dVal += val;
      else if (s.indexOf('indirect') === 0) iVal += val;
    }
  });
  return {
    directValue: dVal,
    indirectValue: iVal,
    meta: { source: 'ActiveCampaign → ac_deals_ytd', status: 'live' },
  };
}

var _lastSplit = null;
function renderSplit(di) {
  if (!di) return;
  _lastSplit = di;
  setChips('splitChips', di.meta || { source: 'ActiveCampaign → ac_deals_ytd', status: 'live' });
  var box = document.getElementById('split-box');
  if (!box) return;

  if (di.meta && di.meta.status === 'pending') {
    renderPendingBody('split-box', di.meta);
    return;
  }

  var dVal = Number(di.directValue) || 0;
  var iVal = Number(di.indirectValue) || 0;
  if (dVal <= 0 && iVal <= 0) {
    if (_charts['splitCanvas']) { _charts['splitCanvas'].destroy(); delete _charts['splitCanvas']; }
    box.innerHTML = '<div class="muted" style="padding:40px;text-align:center">No won deals with Direct / Indirect deal source in this range.</div>';
    return;
  }

  if (!document.getElementById('splitCanvas')) {
    if (_charts['splitCanvas']) { _charts['splitCanvas'].destroy(); delete _charts['splitCanvas']; }
    box.innerHTML = '<canvas id="splitCanvas"></canvas>';
  }
  pieChart('splitCanvas', [
    { label: 'Direct', value: dVal },
    { label: 'Indirect', value: iVal },
  ]);
}

function ioFromDealsRows() {
  var rows = filteredDealsRows();
  var inbound = 0, outbound = 0;
  rows.forEach(function (r) {
    var s = (r.inboundOrOutbound || '').toLowerCase();
    if (s.indexOf('inbound') === 0) inbound++;
    else if (s.indexOf('outbound') === 0) outbound++;
  });
  return {
    inbound: inbound,
    outbound: outbound,
    meta: { source: 'ActiveCampaign → ac_deals_ytd', status: 'live' },
  };
}

var _lastIO = null;
function renderInboundOutbound(io) {
  if (!io) return;
  _lastIO = io;
  setChips('ioChips', io.meta || { source: 'ActiveCampaign → ac_deals_ytd', status: 'live' });
  var box = document.getElementById('io-box');
  if (!box) return;

  if (io.meta && io.meta.status === 'pending') {
    renderPendingBody('io-box', io.meta);
    return;
  }

  var inVal = Number(io.inbound) || 0;
  var outVal = Number(io.outbound) || 0;
  if (inVal <= 0 && outVal <= 0) {
    if (_charts['ioCanvas']) { _charts['ioCanvas'].destroy(); delete _charts['ioCanvas']; }
    box.innerHTML = '<div class="muted" style="padding:40px;text-align:center">No deals with Inbound / Outbound source in this range.</div>';
    return;
  }

  if (!document.getElementById('ioCanvas')) {
    if (_charts['ioCanvas']) { _charts['ioCanvas'].destroy(); delete _charts['ioCanvas']; }
    box.innerHTML = '<canvas id="ioCanvas"></canvas>';
  }
  pieChart('ioCanvas', [
    { label: 'Inbound', value: inVal },
    { label: 'Outbound', value: outVal },
  ]);
}

var CONF_PIPELINE = 'Keynotes // Workshops // Immersive (LIV)';
var MAG_PIPELINE = 'MAG_Team_Offsite (JAYCEL)';

function streamFromDeals(pipelineName) {
  var rows = filteredDealsRows().filter(function (r) {
    return (r.pipeline || '').trim().toLowerCase() === pipelineName.trim().toLowerCase();
  });
  var totalVal = 0;
  var wonVal = 0;
  var monthMap = {};

  rows.forEach(function (r) {
    var val = Number(r.dealValue) || 0;
    totalVal += val;
    if (r.status === 'won') wonVal += val;

    var m = r.cdate ? String(r.cdate).slice(0, 7) : '';
    if (m) {
      if (!monthMap[m]) monthMap[m] = { month: m, value: 0, wonValue: 0, count: 0, wonCount: 0 };
      monthMap[m].value += val;
      if (r.status === 'won') {
        monthMap[m].wonValue += val;
        monthMap[m].wonCount++;
      }
      monthMap[m].count++;
    }
  });

  var existingMonths = Object.keys(monthMap).sort();
  var r = rangeMonths();
  var months = [];
  if (r.fromM && r.toM) {
    var cur = r.fromM;
    var steps = 0;
    while (cur <= r.toM && steps++ < 120) {
      months.push(cur);
      var p = cur.split('-');
      var y = +p[0], mon = +p[1] + 1;
      if (mon > 12) { mon = 1; y++; }
      cur = y + '-' + (mon < 10 ? '0' : '') + mon;
    }
  } else if (existingMonths.length) {
    var cur = existingMonths[0];
    var endM = new Date().toISOString().slice(0, 7);
    if (existingMonths[existingMonths.length - 1] > endM) {
      endM = existingMonths[existingMonths.length - 1];
    }
    var steps = 0;
    while (cur <= endM && steps++ < 120) {
      months.push(cur);
      var p = cur.split('-');
      var y = +p[0], mon = +p[1] + 1;
      if (mon > 12) { mon = 1; y++; }
      cur = y + '-' + (mon < 10 ? '0' : '') + mon;
    }
  }

  var monthly = months.map(function (m) {
    return monthMap[m] || { month: m, value: 0, wonValue: 0, count: 0, wonCount: 0 };
  });

  return {
    pipeline: pipelineName,
    totalVal: totalVal,
    wonVal: wonVal,
    count: rows.length,
    monthly: monthly,
  };
}

function renderStreamChart(boxId, canvasId, monthlyData, color, emptyMsg) {
  var box = document.getElementById(boxId);
  if (!box) return;

  if (!monthlyData || !monthlyData.length || monthlyData.every(function (d) { return (d.value || 0) === 0; })) {
    if (_charts[canvasId]) { _charts[canvasId].destroy(); delete _charts[canvasId]; }
    box.innerHTML = '<div class="muted" style="padding:40px;text-align:center">' + esc(emptyMsg || 'No deals in this range.') + '</div>';
    return;
  }

  if (!document.getElementById(canvasId)) {
    if (_charts[canvasId]) { _charts[canvasId].destroy(); delete _charts[canvasId]; }
    box.innerHTML = '<canvas id="' + canvasId + '"></canvas>';
  }

  var labels = monthlyData.map(function (d) { return d.month ? monthLabel(d.month) : (d.year || ''); });
  var values = monthlyData.map(function (d) { return d.value || 0; });
  barChart(canvasId, labels, values, { colors: color });
}

var _lastSalesData = null;
function renderSalesStreams(toplineSales) {
  if (!document.getElementById('salesKpis')) return;   // Sales & Enquiries tab only
  if (toplineSales) _lastSalesData = toplineSales;
  var ts = _lastSalesData;
  var meta = { source: 'ActiveCampaign → ac_deals_ytd', status: 'live' };
  var confData = null, magData = null;

  if (ALL_DEALS_ROWS && ALL_DEALS_ROWS.length) {
    var confStream = streamFromDeals(CONF_PIPELINE);
    var magStream = streamFromDeals(MAG_PIPELINE);

    confData = {
      kpi: {
        value: confStream.totalVal,
        unit: 'currency',
        meta: meta,
      },
      sub: confStream.count ? (confStream.count + ' deal' + (confStream.count === 1 ? '' : 's')) : '0 deals',
      monthly: confStream.monthly,
      meta: meta,
    };

    magData = {
      kpi: {
        value: magStream.totalVal,
        unit: 'currency',
        meta: meta,
      },
      sub: magStream.count ? (magStream.count + ' deal' + (magStream.count === 1 ? '' : 's')) : '0 deals',
      monthly: magStream.monthly,
      meta: meta,
    };
  } else if (ts) {
    var sConf = ts.conferenceIncome || {};
    var sMag = ts.magExperiences || {};
    var sConfTrend = (ts.conferenceIncomeTrend && ts.conferenceIncomeTrend.data) || [];
    var sMagTrend = (ts.magExperiencesTrend && ts.magExperiencesTrend.data) || [];

    confData = {
      kpi: sConf,
      sub: (sConf.meta && sConf.meta.status === 'live') ? 'From ac_deals_ytd' : '',
      monthly: sConfTrend,
      meta: sConf.meta || meta,
    };

    magData = {
      kpi: sMag,
      sub: (sMag.meta && sMag.meta.status === 'live') ? 'From ac_deals_ytd' : '',
      monthly: sMagTrend,
      meta: sMag.meta || meta,
    };
  }

  if (!confData || !magData) return;

  renderKpis('salesKpis', [
    { label: 'Conference income', metric: confData.kpi, sub: confData.sub },
    { label: 'MAG Experiences income', metric: magData.kpi, sub: magData.sub },
  ]);

  setChips('confIncChips', confData.meta);
  setChips('magIncChips', magData.meta);

  renderStreamChart('confInc-box', 'confIncCanvas', confData.monthly, '#3b6ef0', 'No Conference deals in this range.');
  renderStreamChart('magInc-box', 'magIncCanvas', magData.monthly, '#f0a63b', 'No MAG Experiences deals in this range.');
}

function confOverviewFromDeals() {
  var rows = filteredDealsRows().filter(function (r) {
    return (r.pipeline || '').trim().toLowerCase() === CONF_PIPELINE.trim().toLowerCase();
  });
  var allDeals = rows.length;
  var wonDeals = 0;
  var wonValue = 0;
  var monthMap = {};

  rows.forEach(function (r) {
    var isWon = r.status === 'won';
    var val = Number(r.dealValue) || 0;
    if (isWon) {
      wonDeals++;
      wonValue += val;
    }
    var m = r.cdate ? String(r.cdate).slice(0, 7) : '';
    if (m) {
      if (!monthMap[m]) monthMap[m] = { month: m, all: 0, won: 0, wonValue: 0 };
      monthMap[m].all++;
      if (isWon) {
        monthMap[m].won++;
        monthMap[m].wonValue += val;
      }
    }
  });

  var winRate = allDeals > 0 ? Math.round((wonDeals / allDeals) * 100) : null;
  var avgDealValue = wonDeals > 0 ? Math.round(wonValue / wonDeals) : null;

  var existingMonths = Object.keys(monthMap).sort();
  var r = rangeMonths();
  var months = [];
  if (r.fromM && r.toM) {
    var cur = r.fromM;
    var steps = 0;
    while (cur <= r.toM && steps++ < 120) {
      months.push(cur);
      var p = cur.split('-');
      var y = +p[0], mon = +p[1] + 1;
      if (mon > 12) { mon = 1; y++; }
      cur = y + '-' + (mon < 10 ? '0' : '') + mon;
    }
  } else if (existingMonths.length) {
    var cur = existingMonths[0];
    var endM = new Date().toISOString().slice(0, 7);
    if (existingMonths[existingMonths.length - 1] > endM) {
      endM = existingMonths[existingMonths.length - 1];
    }
    var steps = 0;
    while (cur <= endM && steps++ < 120) {
      months.push(cur);
      var p = cur.split('-');
      var y = +p[0], mon = +p[1] + 1;
      if (mon > 12) { mon = 1; y++; }
      cur = y + '-' + (mon < 10 ? '0' : '') + mon;
    }
  }

  var wonTrend = months.map(function (m) {
    return { month: m, value: monthMap[m] ? monthMap[m].won : 0 };
  });
  var wrTrend = months.map(function (m) {
    var item = monthMap[m];
    return { month: m, value: (item && item.all > 0) ? Math.round((item.won / item.all) * 100) : null };
  });
  var wonRevTrend = months.map(function (m) {
    return { month: m, value: monthMap[m] ? monthMap[m].wonValue : 0 };
  });

  return {
    allDeals: allDeals,
    wonDeals: wonDeals,
    wonValue: wonValue,
    winRate: winRate,
    avgDealValue: avgDealValue,
    wonTrend: wonTrend,
    wrTrend: wrTrend,
    wonRevTrend: wonRevTrend,
  };
}

var _lastConference = null;
function renderConferenceOverview(confFromTopline) {
  if (!document.getElementById('confKpis')) return;   // Conference tab only
  if (confFromTopline) _lastConference = confFromTopline;
  var c = _lastConference;
  if (!c) return;

  var meta = { source: 'ActiveCampaign → ac_deals_ytd', status: 'live' };
  var dealsWonMetric, winRateMetric, avgDealMetric;
  var dealsWonTrend, winRateTrendData, wonRevTrend;
  var dealsWonSub = '', winRateSub = '', avgDealSub = '';

  if (ALL_DEALS_ROWS && ALL_DEALS_ROWS.length) {
    var ov = confOverviewFromDeals();
    dealsWonMetric = { value: ov.wonDeals, unit: 'count', meta: meta };
    dealsWonSub = ov.allDeals ? (ov.wonDeals + ' won of ' + ov.allDeals + ' deals') : '0 deals';

    winRateMetric = ov.winRate != null
      ? { value: ov.winRate, unit: 'percent', meta: meta }
      : { value: null, unit: 'percent', meta: meta };
    winRateSub = ov.allDeals > 0 ? (ov.wonDeals + ' / ' + ov.allDeals + ' deals') : 'No deals';

    avgDealMetric = ov.avgDealValue != null
      ? { value: ov.avgDealValue, unit: 'currency', meta: meta }
      : { value: null, unit: 'currency', meta: meta };
    avgDealSub = ov.wonDeals > 0 ? ('Total won: ' + fmt(ov.wonValue, 'currency')) : 'No won deals';

    dealsWonTrend = { data: ov.wonTrend, meta: meta };
    winRateTrendData = { data: ov.wrTrend, meta: meta };
    wonRevTrend = { data: ov.wonRevTrend, meta: meta };
  } else {
    dealsWonMetric = c.kpis.dealsWon;
    winRateMetric = c.kpis.winRate;
    avgDealMetric = c.kpis.avgDealValue;
    dealsWonTrend = c.dealsWonTrend;
    winRateTrendData = c.winRateTrend;
    wonRevTrend = c.wonRevenueTrend;
  }

  // 1. Render Conference KPIs
  renderKpis('confKpis', [
    { label: 'Deals won', metric: dealsWonMetric, sub: dealsWonSub },
    { label: 'Win rate', metric: winRateMetric, sub: winRateSub },
    { label: 'Avg won deal value', metric: avgDealMetric, sub: avgDealSub },
    { label: 'Demos booked', metric: c.kpis.demosBooked },
  ]);

  // 2. Render Graph 1: Deals won per month
  barSection('won-box', 'wonCanvas', 'wonChips', dealsWonTrend,
    function (d) { return monthLabel(d.month); }, function (d) { return d.value; }, { colors: '#3b6ef0' });

  // 3. Render Graph 2: Win rate per month
  setChips('wrChips', winRateTrendData.meta);
  var hasWrData = winRateTrendData && winRateTrendData.data && winRateTrendData.data.some(function (d) { return d.value != null; });
  if (winRateTrendData.meta.status === 'pending' || !hasWrData) {
    if (winRateTrendData.meta.status === 'pending') {
      renderPendingBody('wr-box', winRateTrendData.meta);
    } else {
      if (_charts['winRateCanvas']) { _charts['winRateCanvas'].destroy(); delete _charts['winRateCanvas']; }
      var box = document.getElementById('wr-box');
      if (box) box.innerHTML = '<div class="muted" style="padding:40px;text-align:center">No win rate data in this range.</div>';
    }
  } else {
    if (!document.getElementById('winRateCanvas')) {
      if (_charts['winRateCanvas']) { _charts['winRateCanvas'].destroy(); delete _charts['winRateCanvas']; }
      document.getElementById('wr-box').innerHTML = '<canvas id="winRateCanvas"></canvas>';
    }
    lineChart('winRateCanvas', winRateTrendData.data,
      [{ label: 'Win rate %', key: 'value', color: '#7c5cff' }],
      { xKey: 'month', xLabel: monthLabel });
  }

  // 4. Render Graph 3: Won revenue per month
  barSection('wrev-box', 'wonRevCanvas', 'wrevChips', wonRevTrend,
    function (d) { return monthLabel(d.month); }, function (d) { return d.value; }, { colors: '#17a673' });

  // 5. Demos booked per month
  barSection('demo-box', 'demoCanvas', 'demoChips', c.demosTrend,
    function (d) { return monthLabel(d.month); }, function (d) { return d.value; }, { colors: '#f0a63b' });

  // 6. Direct vs Indirect — share of income (won) + # of leads (all deals)
  renderDiPie('diShare-body', 'diShareCanvas', 'diShareChips', c.directIndirectShare,
    'No won conference deals with income in this range.');
  renderDiPie('diLeads-body', 'diLeadsCanvas', 'diLeadsChips', c.directIndirectLeads,
    'No conference deals in this range.');
}

// Sum a Direct/Indirect monthly series ([{month,direct,indirect}]) over the
// (already date-range-filtered) section into a two-slice Direct vs Indirect pie.
function renderDiPie(bodyId, canvasId, chipsId, sec, emptyText) {
  var meta = sec && sec.meta;
  var chipsEl = document.getElementById(chipsId);
  if (chipsEl) {
    chipsEl.innerHTML = (meta && meta.status !== 'pending' && typeof infoTip === 'function')
      ? infoTip(meta.note, meta.source)
      : metaChips(meta);
  }
  var body = document.getElementById(bodyId);
  if (!body) return;
  if (!sec || (meta && meta.status === 'pending')) {
    renderPendingBody(bodyId, meta || {});
    return;
  }
  var dir = 0, ind = 0;
  (sec.data || []).forEach(function (d) {
    dir += Number(d.direct) || 0;
    ind += Number(d.indirect) || 0;
  });
  if (dir <= 0 && ind <= 0) {
    if (_charts[canvasId]) { _charts[canvasId].destroy(); delete _charts[canvasId]; }
    body.innerHTML = '<div class="muted" style="padding:40px;text-align:center">' + esc(emptyText) + '</div>';
    return;
  }
  if (!document.getElementById(canvasId)) {
    if (_charts[canvasId]) { _charts[canvasId].destroy(); delete _charts[canvasId]; }
    body.innerHTML = '<div class="chart-box"><canvas id="' + canvasId + '"></canvas></div>';
  }
  pieChart(canvasId, [
    { label: 'Direct', value: dir },
    { label: 'Indirect', value: ind },
  ]);
}

function loadAcDeals() {
  // The AC-deals set backs the Overview table AND the deals-derived figures on the
  // Sales & Enquiries / Conference tabs. Fetch it whenever a date toolbar is present;
  // every downstream render guards on its own DOM, so only this page's widgets repaint.
  if (!document.getElementById('solFrom')) return;
  var host = document.getElementById('acDealsRows');
  if (host) host.innerHTML = '<div class="muted" style="padding:14px">Loading AC deals…</div>';
  fetchJSON('/api/sales/ac-deals').then(function (data) {
    ALL_DEALS_ROWS = (data.rows && data.rows.data) || [];
    setChips('acDealsChips', data.rows && data.rows.meta);
    renderDealsTable(filteredDealsRows());
    if (!_lastSplit) renderSplit(splitFromDealsRows());
    if (!_lastIO) renderInboundOutbound(ioFromDealsRows());
    renderSalesStreams(_lastSalesData);
    renderConferenceOverview(_lastConference);
  }).catch(function (err) {
    console.error(err);
    if (host) host.innerHTML = '<div class="needs-setup"><strong>Couldn’t load AC deals</strong><span>' + esc(err.message) + '</span></div>';
  });
}

var _last = null;
// Re-render with the current filter. Every leaf renderer guards its own DOM, so
// this single pipeline is safe on each Sales tab and repaints only what exists.
function apply() {
  if (_last) renderTopline(_last);
  loadCards();
  renderDealsTable(filteredDealsRows());
  if (ALL_DEALS_ROWS.length) {
    renderSplit(splitFromDealsRows());
    renderInboundOutbound(ioFromDealsRows());
    renderSalesStreams(_lastSalesData);
    renderConferenceOverview(_lastConference);
  } else {
    if (_lastSplit) renderSplit(_lastSplit);
    if (_lastIO) renderInboundOutbound(_lastIO);
    if (_lastSalesData) renderSalesStreams(_lastSalesData);
    if (_lastConference) renderConferenceOverview(_lastConference);
  }
}
function loadTopline() {
  if (!document.getElementById('solFrom')) return;
  fetchJSON('/api/sales/topline')
    .then(function (data) { _last = data; renderTopline(data); })
    .catch(function (err) { console.error('[sales overview]', err); });
}

// ---- Top-Line Header cards (ac_deals_ytd, filtered server-side by date) ----
var _cardsKey = null, _cardsSeq = 0;
function renderCards(p) {
  if (!document.getElementById('kpis')) return;   // Overview tab only
  var c = p.cards, di = c.directIndirect || {};
  var diSub = di.directPct != null
    ? 'Direct ' + fmt(di.directValue, 'currency') + ' · Indirect ' + fmt(di.indirectValue, 'currency')
    : 'No won deals with a Deal Source in range';
  renderKpis('kpis', [
    { label: 'Total Income (won deals)', metric: c.totalIncome },
    { label: 'Direct vs Indirect Income', metric: di, sub: diSub },
    { label: 'Speaking Enquiries', metric: c.speakingEnquiries },
    { label: 'Bureau', metric: c.bureau },
    { label: 'Tailor', metric: c.tailor },
    { label: 'Inbound', metric: c.inbound },
    { label: 'Outbound', metric: c.outbound },
  ]);
  var sub = document.getElementById('kpisSub');
  if (sub) {
    var r = p.range || {};
    var txt = (r.from || r.to)
      ? 'ActiveCampaign deals created ' + (r.from ? fmtDate(r.from) : 'start of year') + ' → ' + (r.to ? fmtDate(r.to) : 'today')
      : 'ActiveCampaign deals created year to date';
    if (p.syncedAt) txt += ' · synced ' + fmtDate(p.syncedAt);
    sub.textContent = txt;
  }
  renderSplit(di);
  var ioData = {
    inbound: (c.inbound && c.inbound.value) || 0,
    outbound: (c.outbound && c.outbound.value) || 0,
    meta: (c.inbound && c.inbound.meta) || { source: 'ActiveCampaign → ac_deals_ytd', status: 'live' },
  };
  renderInboundOutbound(ioData);
}
function loadCards() {
  if (!document.getElementById('kpis')) return;   // Overview tab only
  var from = parseInput('solFrom'), to = parseInput('solTo');
  var key = from + '|' + to;
  if (key === _cardsKey) return; // range unchanged (e.g. theme toggle)
  _cardsKey = key;
  var seq = ++_cardsSeq;
  var qs = [];
  if (from) qs.push('from=' + encodeURIComponent(from));
  if (to) qs.push('to=' + encodeURIComponent(to));
  fetchJSON('/api/sales/topline-cards' + (qs.length ? '?' + qs.join('&') : ''))
    .then(function (p) { if (seq === _cardsSeq) renderCards(p); }) // ignore stale responses
    .catch(function (err) { _cardsKey = null; console.error('[sales overview cards]', err); });
}

// Set the From/To inputs to a trailing `days` window (0 = clear / All), then re-render.
function setQuick(days) {
  var from = document.getElementById('solFrom'), to = document.getElementById('solTo');
  if (!from || !to) return;
  if (!days) { from.value = ''; to.value = ''; }
  else {
    var end = new Date();
    var start = new Date(); start.setDate(start.getDate() - days);
    to.value = end.toISOString().slice(0, 10);
    from.value = start.toISOString().slice(0, 10);
  }
  apply();
}
function clearQuickActive() {
  document.querySelectorAll('#solQuick button').forEach(function (x) { x.classList.remove('active'); });
}
function wireToolbar() {
  if (!document.getElementById('solFrom')) return;
  document.getElementById('solFrom').addEventListener('change', function () { clearQuickActive(); apply(); });
  document.getElementById('solTo').addEventListener('change', function () { clearQuickActive(); apply(); });
  document.querySelectorAll('#solQuick button').forEach(function (b) {
    b.addEventListener('click', function () {
      clearQuickActive();
      b.classList.add('active');
      setQuick(Number(b.getAttribute('data-days')));
    });
  });
  var reset = document.getElementById('solReset');
  if (reset) reset.addEventListener('click', function () {
    clearQuickActive();
    var all = document.querySelector('#solQuick button[data-days="0"]');
    if (all) all.classList.add('active');
    setQuick(0);
  });
  var dealsToggle = document.getElementById('acDealsToggle');
  if (dealsToggle) dealsToggle.addEventListener('click', function () {
    var section = document.getElementById('acDealsSection');
    if (!section) return;
    var show = section.style.display === 'none';
    section.style.display = show ? '' : 'none';
    dealsToggle.setAttribute('aria-expanded', show ? 'true' : 'false');
    dealsToggle.textContent = show ? 'Hide ACS Deals Table' : 'See ACS Deals Table';
  });
}

/* One shared bootstrap for every Sales tab. `activeKey` highlights the tab in the
   horizontal sub-tab bar. Pages with a date toolbar (#solFrom) load their data;
   the Breakdowns tab has no toolbar, so it only renders the static scaffolding. */
function initSales(activeKey) {
  syncTopbarHeight();
  window.addEventListener('resize', syncTopbarHeight);
  initPage('sales'); // login / top-bar / theme only — these pages render their own KPIs
  renderSalesSidebar(activeKey);
  window.onThemeChange = apply; // re-colour charts (respecting the active filter)
  renderDeeper();               // guarded — paints only on the Breakdowns tab
  if (currentUser() && document.getElementById('solFrom')) {
    wireToolbar();
    loadCards();     // guarded — Overview tab only
    loadTopline();
    loadAcDeals();
  }
}
