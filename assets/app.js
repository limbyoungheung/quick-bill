/* QuickBill — invoice & quote generator. 100% client-side: no network, no uploads. */
(function () {
  'use strict';

  /* ======================================================================
   * Small helpers
   * ==================================================================== */
  function el(id) { return document.getElementById(id); }
  function str(v) { return v === null || v === undefined ? '' : String(v); }
  function num(v, dflt) {
    var n = parseFloat(v);
    return isFinite(n) ? n : (dflt === undefined ? 0 : dflt);
  }
  function esc(v) {
    return str(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function closestEl(node, sel) {
    while (node && node !== document) {
      if (node.nodeType === 1 && node.matches && node.matches(sel)) return node;
      node = node.parentNode;
    }
    return null;
  }
  function pad2(n) { return ('0' + n).slice(-2); }

  /* ======================================================================
   * Site-wide behaviour (theme toggle, template search)
   * ==================================================================== */
  function initSite() {
    var root = document.documentElement;
    var tgl = el('themeToggle');
    function syncIcon() {
      if (tgl) tgl.textContent = root.getAttribute('data-theme') === 'dark' ? '☀️' : '🌙';
    }
    if (tgl) {
      syncIcon();
      tgl.addEventListener('click', function () {
        var next = root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
        root.setAttribute('data-theme', next);
        try { localStorage.setItem('quickbill-theme', next); } catch (e) { /* ignore */ }
        syncIcon();
      });
    }

    var search = el('tplSearch');
    if (search) {
      var cards = Array.prototype.slice.call(document.querySelectorAll('.tpl-card'));
      var noRes = el('noResults');
      search.addEventListener('input', function () {
        var q = search.value.trim().toLowerCase();
        var shown = 0;
        cards.forEach(function (c) {
          var hit = !q || (c.getAttribute('data-search') || '').toLowerCase().indexOf(q) !== -1;
          c.classList.toggle('hidden', !hit);
          if (hit) shown++;
        });
        if (noRes) noRes.classList.toggle('show', shown === 0);
      });
    }
  }

  /* ======================================================================
   * QuickBill data model
   * ==================================================================== */
  var STORE = { draft: 'quickbill.v1.draft', history: 'quickbill.v1.history' };
  var DESIGNS = ['classic', 'slate', 'bold'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var CURRENCIES = {
    USD: { label: 'USD $', prefix: '', sym: '$', decimals: 2 },
    EUR: { label: 'EUR €', prefix: '', sym: '€', decimals: 2 },
    GBP: { label: 'GBP £', prefix: '', sym: '£', decimals: 2 },
    KRW: { label: 'KRW ₩', prefix: '', sym: '₩', decimals: 0 },
    JPY: { label: 'JPY ¥', prefix: '', sym: '¥', decimals: 0 },
    CAD: { label: 'CAD $', prefix: 'CAD ', sym: '$', decimals: 2 },
    AUD: { label: 'AUD $', prefix: 'AUD ', sym: '$', decimals: 2 }
  };

  function curInfo(code) { return CURRENCIES[code] || CURRENCIES.USD; }

  /* Format an amount held in minor units (cents; whole units for KRW/JPY). */
  function fmtUnits(units, code) {
    var c = curInfo(code);
    var neg = units < 0;
    var digits = String(Math.abs(Math.round(units)));
    var whole = digits, frac = '';
    if (c.decimals > 0) {
      while (digits.length <= c.decimals) digits = '0' + digits;
      whole = digits.slice(0, digits.length - c.decimals);
      frac = digits.slice(-c.decimals);
    }
    whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + c.prefix + c.sym + whole + (c.decimals > 0 ? '.' + frac : '');
  }
  function fmtQty(v) {
    var n = num(v, 0);
    if (Math.abs(n - Math.round(n)) < 1e-9) return String(Math.round(n));
    return String(Math.round(n * 10000) / 10000);
  }

  /* Calendar helpers pinned to Asia/Seoul so the invoice number and dates
     are stable for the user whatever the device timezone is. */
  function todayKST() { return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); }
  function addDays(iso, n) {
    var d = new Date(iso + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function kstDateOf(isoString) {
    var t = Date.parse(isoString);
    if (!isFinite(t)) return str(isoString).slice(0, 10);
    return new Date(t + 9 * 3600 * 1000).toISOString().slice(0, 10);
  }
  function fmtDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return iso || '—';
    var mi = parseInt(m[2], 10);
    if (mi < 1 || mi > 12) return iso;
    return MONTHS[mi - 1] + ' ' + parseInt(m[3], 10) + ', ' + m[1];
  }

  function emptyDoc() {
    return {
      mode: 'invoice', design: 'classic', paper: 'a4', currency: 'USD', logo: null,
      number: '', issueDate: '', dueDate: '',
      from: { name: '', email: '', phone: '', address: '', taxId: '' },
      to: { name: '', email: '', address: '' },
      items: [{ desc: '', qty: 1, rate: 0 }],
      discountType: 'pct', discountValue: 0, taxRate: 0, shipping: 0, amountPaid: 0,
      notes: '', payment: '', terms: ''
    };
  }

  function normalizeDoc(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var d = emptyDoc();
    d.mode = raw.mode === 'quote' ? 'quote' : 'invoice';
    d.design = DESIGNS.indexOf(raw.design) !== -1 ? raw.design : 'classic';
    d.paper = raw.paper === 'letter' ? 'letter' : 'a4';
    d.currency = CURRENCIES[raw.currency] ? raw.currency : 'USD';
    d.logo = typeof raw.logo === 'string' && /^data:image\//i.test(raw.logo) ? raw.logo : null;
    d.number = str(raw.number);
    d.issueDate = /^\d{4}-\d{2}-\d{2}$/.test(str(raw.issueDate)) ? raw.issueDate : '';
    d.dueDate = /^\d{4}-\d{2}-\d{2}$/.test(str(raw.dueDate)) ? raw.dueDate : '';
    var f = raw.from && typeof raw.from === 'object' ? raw.from : {};
    var t = raw.to && typeof raw.to === 'object' ? raw.to : {};
    d.from = { name: str(f.name), email: str(f.email), phone: str(f.phone), address: str(f.address), taxId: str(f.taxId) };
    d.to = { name: str(t.name), email: str(t.email), address: str(t.address) };
    if (Array.isArray(raw.items)) {
      d.items = raw.items.slice(0, 200).map(function (it) {
        it = it && typeof it === 'object' ? it : {};
        return {
          desc: str(it.desc),
          qty: it.qty === '' || it.qty === null || it.qty === undefined ? '' : num(it.qty, 0),
          rate: it.rate === '' || it.rate === null || it.rate === undefined ? '' : num(it.rate, 0)
        };
      });
    }
    if (!d.items.length) d.items = [{ desc: '', qty: 1, rate: 0 }];
    d.discountType = raw.discountType === 'flat' ? 'flat' : 'pct';
    d.discountValue = Math.max(0, num(raw.discountValue, 0));
    d.taxRate = Math.max(0, num(raw.taxRate, 0));
    d.shipping = Math.max(0, num(raw.shipping, 0));
    d.amountPaid = Math.max(0, num(raw.amountPaid, 0));
    d.notes = str(raw.notes);
    d.payment = str(raw.payment);
    d.terms = str(raw.terms);
    return d;
  }

  /* All money maths in integer minor units — no floating-point drift. */
  function calc(doc) {
    var c = curInfo(doc.currency);
    var u = Math.pow(10, c.decimals);
    var lines = (doc.items || []).map(function (it) {
      return Math.round(num(it.qty, 0) * Math.round(num(it.rate, 0) * u));
    });
    var subtotal = lines.reduce(function (a, b) { return a + b; }, 0);
    var dv = Math.max(0, num(doc.discountValue, 0));
    var discount = doc.discountType === 'flat' ? Math.round(dv * u) : Math.round(subtotal * dv / 100);
    discount = Math.max(0, Math.min(subtotal, discount));
    var taxable = subtotal - discount;
    var tr = Math.max(0, num(doc.taxRate, 0));
    var tax = Math.round(taxable * tr / 100);
    var shipping = Math.max(0, Math.round(num(doc.shipping, 0) * u));
    var total = taxable + tax + shipping;
    var paid = Math.max(0, Math.round(num(doc.amountPaid, 0) * u));
    var balance = total - paid;
    return {
      u: u, lines: lines, subtotal: subtotal, discount: discount, taxable: taxable,
      tax: tax, taxRate: tr, shipping: shipping, total: total, paid: paid, balance: balance
    };
  }

  function nextNumber(mode, hist, avoidNumber) {
    var prefix = mode === 'quote' ? 'QUO' : 'INV';
    var year = todayKST().slice(0, 4);
    var re = new RegExp('^' + prefix + '-' + year + '-(\\d+)$');
    var max = 0;
    function scan(n) {
      var m = re.exec(str(n));
      if (m) max = Math.max(max, parseInt(m[1], 10));
    }
    (hist || []).forEach(function (h) { if (h && h.doc) scan(h.doc.number); });
    scan(avoidNumber);
    return prefix + '-' + year + '-' + ('000' + (max + 1)).slice(-3);
  }

  /* ======================================================================
   * Sample documents & templates
   * ==================================================================== */
  function makeSample(mode, hist, avoidNumber) {
    var today = todayKST();
    var isQ = mode === 'quote';
    var d = emptyDoc();
    d.mode = mode;
    d.design = isQ ? 'slate' : 'classic';
    d.currency = 'USD';
    d.number = nextNumber(mode, hist, avoidNumber);
    d.issueDate = today;
    d.dueDate = addDays(today, isQ ? 30 : 14);
    d.from = {
      name: 'Northwind Studio', email: 'hello@northwind.example', phone: '+1 (555) 010-2030',
      address: '1200 Market Street, Suite 4\nSan Francisco, CA 94103', taxId: ''
    };
    d.to = { name: 'Acme Corp', email: 'billing@acme.example', address: '500 Industrial Way\nAustin, TX 78701' };
    if (isQ) {
      d.items = [
        { desc: 'Website redesign — discovery, design & build', qty: 1, rate: 4500 },
        { desc: 'Copywriting (per page)', qty: 6, rate: 180 },
        { desc: 'SEO setup & analytics', qty: 1, rate: 650 }
      ];
      d.discountType = 'pct'; d.discountValue = 5; d.taxRate = 0; d.shipping = 0; d.amountPaid = 0;
      d.notes = 'This quote is valid for 30 days. Timeline: 6 weeks from approval.';
      d.payment = '50% deposit to start, 50% on delivery. Bank transfer or card.';
      d.terms = 'Prices in USD. Additional pages or revisions quoted separately.';
    } else {
      d.items = [
        { desc: 'Brand identity design — logo & style guide', qty: 1, rate: 1800 },
        { desc: 'Landing page design (5 sections)', qty: 1, rate: 1200 },
        { desc: 'Design consultation (hourly)', qty: 3, rate: 120 }
      ];
      d.discountType = 'pct'; d.discountValue = 10; d.taxRate = 8.25; d.shipping = 0; d.amountPaid = 1000;
      d.notes = 'Thank you for your business!';
      d.payment = 'Bank transfer — Northwind Studio · Acct 000-123456 · Routing 021000021\nCard payments: pay.northwind.example';
      d.terms = 'Payment due within 14 days of the invoice date. Late payments may incur a 1.5% monthly fee.';
    }
    return d;
  }

  var TEMPLATES = {
    'freelancer-invoice': {
      mode: 'invoice', design: 'classic', currency: 'USD', dueDays: 14,
      from: { name: 'Jordan Rivera Design', email: 'hello@jordanrivera.example', phone: '+1 (555) 014-2200', address: '48 Harbor Lane, Studio 2\nPortland, OR 97209', taxId: '' },
      to: { name: 'Brightline Marketing', email: 'accounts@brightline.example', address: '220 Commerce Ave\nSeattle, WA 98101' },
      items: [
        { desc: 'Brand identity design — logo, palette & style guide', qty: 1, rate: 1500 },
        { desc: 'Social media template pack (12 templates)', qty: 1, rate: 450 },
        { desc: 'Design consultation (hourly)', qty: 3, rate: 95 }
      ],
      discountType: 'pct', discountValue: 0, taxRate: 0, shipping: 0, amountPaid: 0,
      notes: 'Thank you for working with Jordan Rivera Design.',
      payment: 'Bank transfer or card. Payment link: pay.jordanrivera.example',
      terms: 'Payment due within 14 days. 50% deposit required for projects over $2,000.'
    },
    'consulting-invoice': {
      mode: 'invoice', design: 'slate', currency: 'USD', dueDays: 30,
      from: { name: 'Mercer Consulting Group', email: 'consulting@mercer-group.example', phone: '+1 (555) 018-4477', address: '700 Madison Plaza, Floor 9\nChicago, IL 60602', taxId: '' },
      to: { name: 'Halcyon Logistics', email: 'ap@halcyon.example', address: '88 Freight Road\nDetroit, MI 48201' },
      items: [
        { desc: 'Operations audit — 2 days on site', qty: 2, rate: 1400 },
        { desc: 'Process improvement roadmap', qty: 1, rate: 1200 },
        { desc: 'Executive workshop (half day)', qty: 1, rate: 950 }
      ],
      discountType: 'pct', discountValue: 0, taxRate: 0, shipping: 0, amountPaid: 0,
      notes: 'Deliverables are shared in the client portal within 5 business days.',
      payment: 'Wire transfer preferred. Reference the invoice number.',
      terms: 'Invoices are payable within 30 days. Travel expenses billed at cost.'
    },
    'web-design-quote': {
      mode: 'quote', design: 'bold', currency: 'USD', dueDays: 30,
      from: { name: 'Northwind Web Studio', email: 'hello@northwind-web.example', phone: '+1 (555) 010-2030', address: '1200 Market Street, Suite 4\nSan Francisco, CA 94103', taxId: '' },
      to: { name: 'Acme Corp', email: 'billing@acme.example', address: '500 Industrial Way\nAustin, TX 78701' },
      items: [
        { desc: 'Website design & build — 8 pages', qty: 1, rate: 4800 },
        { desc: 'Copywriting (per page)', qty: 6, rate: 180 },
        { desc: 'SEO setup & analytics', qty: 1, rate: 650 }
      ],
      discountType: 'pct', discountValue: 5, taxRate: 0, shipping: 0, amountPaid: 0,
      notes: 'Quote valid for 30 days. Timeline: 6 weeks from approval.',
      payment: '50% deposit to start, 50% on delivery.',
      terms: 'Prices in USD. Additional pages or revisions quoted separately.'
    },
    'photography-invoice': {
      mode: 'invoice', design: 'classic', currency: 'USD', dueDays: 14,
      from: { name: 'Lens & Light Photography', email: 'studio@lensandlight.example', phone: '+1 (555) 012-8899', address: '14 Willow Street\nDenver, CO 80205', taxId: '' },
      to: { name: 'Carter Events Co.', email: 'emily@carterevents.example', address: '310 Elm Avenue\nBoulder, CO 80302' },
      items: [
        { desc: 'Wedding photography — 8 hour package', qty: 1, rate: 2600 },
        { desc: 'Edited digital image gallery', qty: 1, rate: 300 },
        { desc: 'Travel fee', qty: 1, rate: 120 }
      ],
      discountType: 'pct', discountValue: 0, taxRate: 0, shipping: 0, amountPaid: 0,
      notes: 'Your online gallery link will arrive within 3 weeks.',
      payment: 'Remaining balance due by bank transfer or card.',
      terms: 'The booking date is reserved upon signed agreement.'
    },
    'cleaning-invoice': {
      mode: 'invoice', design: 'classic', currency: 'USD', dueDays: 7,
      from: { name: 'Fresh Space Cleaning Co.', email: 'office@freshspace.example', phone: '+1 (555) 016-3311', address: '56 Grove Road\nColumbus, OH 43215', taxId: '' },
      to: { name: 'Oakwood Offices Ltd', email: 'facilities@oakwood.example', address: '1030 Oakwood Drive\nColumbus, OH 43220' },
      items: [
        { desc: 'Deep clean — 3,000 sq ft office', qty: 1, rate: 420 },
        { desc: 'Weekly maintenance clean (per visit)', qty: 4, rate: 140 },
        { desc: 'Supplies & consumables', qty: 1, rate: 60 }
      ],
      discountType: 'pct', discountValue: 0, taxRate: 0, shipping: 0, amountPaid: 0,
      notes: 'Next scheduled visit: every Tuesday, 8:00 AM.',
      payment: 'Pay online: freshspace.example/pay',
      terms: 'Cancel or reschedule at least 24 hours before the appointment.'
    },
    'rental-invoice': {
      mode: 'invoice', design: 'slate', currency: 'USD', dueDays: 5,
      from: { name: 'Harborview Properties', email: 'billing@harborview.example', phone: '+1 (555) 019-7070', address: '212 Bayside Court\nSan Diego, CA 92101', taxId: '' },
      to: { name: 'Daniel Kim', email: 'tenant@harborview.example', address: 'Unit 4B, 212 Bayside Court\nSan Diego, CA 92101' },
      items: [
        { desc: 'Monthly rent — Unit 4B', qty: 1, rate: 1850 },
        { desc: 'Parking space', qty: 1, rate: 90 },
        { desc: 'Water & utilities (estimate)', qty: 1, rate: 75 }
      ],
      discountType: 'pct', discountValue: 0, taxRate: 0, shipping: 0, amountPaid: 0,
      notes: 'Rent is due on the 1st of each month.',
      payment: 'Pay to Harborview Properties · Acct 000-4411 · Reference Unit 4B',
      terms: 'A late fee of $50 applies after the 5th of the month.'
    },
    'product-sales-invoice': {
      mode: 'invoice', design: 'bold', currency: 'USD', dueDays: 14,
      from: { name: 'Cedar & Co. Supplies', email: 'orders@cedarco.example', phone: '+1 (555) 011-2640', address: '78 Mill Street\nNashville, TN 37203', taxId: '' },
      to: { name: 'Maple Street Cafe', email: 'buyer@maplestreet.example', address: '45 Maple Street\nNashville, TN 37204' },
      items: [
        { desc: 'Ceramic mug 12 oz (case of 6)', qty: 2, rate: 48 },
        { desc: 'House blend coffee 1 kg', qty: 10, rate: 22 }
      ],
      discountType: 'pct', discountValue: 0, taxRate: 8, shipping: 25, amountPaid: 0,
      notes: 'Thank you for your order.',
      payment: 'Pay by card: cedarco.example/pay · Net 14',
      terms: 'Returns accepted within 30 days in original packaging.'
    },
    'contractor-quote': {
      mode: 'quote', design: 'slate', currency: 'USD', dueDays: 30,
      from: { name: 'Summit Build & Renovate', email: 'office@summitbuild.example', phone: '+1 (555) 013-5522', address: '390 Quarry Road\nSalt Lake City, UT 84104', taxId: '' },
      to: { name: 'L. Garcia', email: 'l.garcia@summitbuild.example', address: '118 Riverside Drive\nSalt Lake City, UT 84101' },
      items: [
        { desc: 'Kitchen remodel — labour & materials', qty: 1, rate: 18500 },
        { desc: 'Permit filing & inspection coordination', qty: 1, rate: 850 },
        { desc: 'Bathroom refresh — tile & fixtures', qty: 1, rate: 6200 }
      ],
      discountType: 'pct', discountValue: 0, taxRate: 0, shipping: 0, amountPaid: 0,
      notes: 'Estimate valid for 30 days. Detailed scope attached on request.',
      payment: '40% deposit on signing, 40% mid-project, 20% on completion.',
      terms: 'Change orders are quoted separately before work begins.'
    },
    'tutoring-invoice': {
      mode: 'invoice', design: 'classic', currency: 'USD', dueDays: 7,
      from: { name: 'Bright Path Tutoring', email: 'hello@brightpath.example', phone: '+1 (555) 017-9080', address: '12 Orchard Way\nMadison, WI 53703', taxId: '' },
      to: { name: 'Sophie Nguyen', email: 'parent.nguyen@brightpath.example', address: '20 Lakeview Terrace\nMadison, WI 53704' },
      items: [
        { desc: 'Math tutoring — 1 hour sessions', qty: 8, rate: 45 },
        { desc: 'Practice workbook & materials', qty: 1, rate: 25 }
      ],
      discountType: 'pct', discountValue: 0, taxRate: 0, shipping: 0, amountPaid: 0,
      notes: 'Sessions: Mon & Wed, 4:00 PM.',
      payment: 'Pay per invoice by card or bank transfer.',
      terms: "Please give 24 hours' notice to reschedule a session."
    },
    'blank-invoice': {
      mode: 'invoice', design: 'classic', currency: 'USD', dueDays: 14,
      from: { name: '', email: '', phone: '', address: '', taxId: '' },
      to: { name: '', email: '', address: '' },
      items: [{ desc: '', qty: 1, rate: 0 }],
      discountType: 'pct', discountValue: 0, taxRate: 0, shipping: 0, amountPaid: 0,
      notes: '', payment: '', terms: ''
    }
  };

  function docFromTemplate(slug, hist) {
    var t = TEMPLATES[slug];
    if (!t) return null;
    var d = emptyDoc();
    var today = todayKST();
    d.mode = t.mode === 'quote' ? 'quote' : 'invoice';
    d.design = DESIGNS.indexOf(t.design) !== -1 ? t.design : 'classic';
    d.currency = CURRENCIES[t.currency] ? t.currency : 'USD';
    d.number = nextNumber(d.mode, hist, '');
    d.issueDate = today;
    d.dueDate = addDays(today, typeof t.dueDays === 'number' ? t.dueDays : (d.mode === 'quote' ? 30 : 14));
    d.from = {
      name: str(t.from && t.from.name), email: str(t.from && t.from.email), phone: str(t.from && t.from.phone),
      address: str(t.from && t.from.address), taxId: str(t.from && t.from.taxId)
    };
    d.to = { name: str(t.to && t.to.name), email: str(t.to && t.to.email), address: str(t.to && t.to.address) };
    d.items = (t.items && t.items.length ? t.items : [{ desc: '', qty: 1, rate: 0 }]).map(function (it) {
      return { desc: str(it.desc), qty: num(it.qty, 1), rate: num(it.rate, 0) };
    });
    d.discountType = t.discountType === 'flat' ? 'flat' : 'pct';
    d.discountValue = num(t.discountValue, 0);
    d.taxRate = num(t.taxRate, 0);
    d.shipping = num(t.shipping, 0);
    d.amountPaid = num(t.amountPaid, 0);
    d.notes = str(t.notes);
    d.payment = str(t.payment);
    d.terms = str(t.terms);
    return normalizeDoc(d);
  }

  /* ======================================================================
   * App state
   * ==================================================================== */
  var state = null;
  var history = [];
  var saveTimer = null;
  var toastTimer = null;
  var previewZoom = 'fit';

  function setStatus(msg, cls) {
    var s = el('qbStatus');
    if (!s) return;
    s.textContent = msg || '';
    s.className = 'qb-status' + (cls ? ' ' + cls : '');
  }
  function toast(msg) {
    var t = el('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }
  function setSaveState(text, warn) {
    var s = el('saveState');
    if (!s) return;
    s.textContent = text;
    s.classList.toggle('warn', !!warn);
  }

  /* ======================================================================
   * Persistence (localStorage only — stays on this device)
   * ==================================================================== */
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveDraft, 250);
  }
  function saveDraft() {
    if (!state) return;
    try {
      localStorage.setItem(STORE.draft, JSON.stringify(state));
      setSaveState('Saved locally ✓', false);
    } catch (e) {
      setSaveState('Autosave unavailable (storage full)', true);
    }
  }
  function loadDraft() {
    try {
      var raw = localStorage.getItem(STORE.draft);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object' || !Array.isArray(obj.items)) return null;
      return normalizeDoc(obj);
    } catch (e) { return null; }
  }
  function loadHistory() {
    try {
      var raw = localStorage.getItem(STORE.history);
      var arr = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (h) { return h && h.doc && typeof h.doc === 'object'; }).map(function (h) {
        return {
          id: str(h.id) || ('h' + Math.random().toString(36).slice(2, 8)),
          savedAt: str(h.savedAt),
          doc: normalizeDoc(h.doc)
        };
      }).slice(0, 30);
    } catch (e) { return []; }
  }
  function saveHistory() {
    var attempt = 0;
    while (attempt < 4) {
      try { localStorage.setItem(STORE.history, JSON.stringify(history)); return true; }
      catch (e) {
        attempt++;
        if (attempt === 1) { history.forEach(function (h, i) { if (i > 0 && h.doc) h.doc.logo = null; }); }
        else if (attempt === 2) { history = history.slice(0, 12); }
        else if (attempt === 3) { history.forEach(function (h) { if (h.doc) h.doc.logo = null; }); }
      }
    }
    return false;
  }

  /* ======================================================================
   * Editor <-> state
   * ==================================================================== */
  function setSegUI(mode) {
    el('modeInvoice').setAttribute('aria-pressed', mode === 'invoice' ? 'true' : 'false');
    el('modeQuote').setAttribute('aria-pressed', mode === 'quote' ? 'true' : 'false');
    el('toLabel').textContent = mode === 'quote' ? 'Prepared for' : 'Bill to';
    el('dueLabel').textContent = mode === 'quote' ? 'Valid until' : 'Due date';
  }

  function renderLogo() {
    var thumb = el('logoThumb');
    if (!thumb) return;
    if (state.logo) {
      thumb.innerHTML = '<img alt="Your logo" src="' + esc(state.logo) + '">';
      thumb.classList.add('has-logo');
      el('btnLogoRemove').disabled = false;
    } else {
      thumb.innerHTML = '<span aria-hidden="true">🏷️</span>';
      thumb.classList.remove('has-logo');
      el('btnLogoRemove').disabled = true;
    }
  }

  function renderItems() {
    var wrap = el('itemsList');
    if (!wrap) return;
    var html = '';
    var last = state.items.length - 1;
    state.items.forEach(function (it, i) {
      html += '<div class="item-row" data-index="' + i + '">' +
        '<div class="item-ord">' +
          '<button type="button" class="icon-btn" data-act="up" aria-label="Move item ' + (i + 1) + ' up"' + (i === 0 ? ' disabled' : '') + '>▲</button>' +
          '<button type="button" class="icon-btn" data-act="down" aria-label="Move item ' + (i + 1) + ' down"' + (i === last ? ' disabled' : '') + '>▼</button>' +
        '</div>' +
        '<input class="item-desc" type="text" value="' + esc(it.desc) + '" placeholder="Description of work or product" aria-label="Item ' + (i + 1) + ' description" autocomplete="off">' +
        '<input class="item-qty" type="number" inputmode="decimal" min="0" step="any" value="' + esc(it.qty) + '" placeholder="Qty" aria-label="Item ' + (i + 1) + ' quantity">' +
        '<input class="item-rate" type="number" inputmode="decimal" min="0" step="any" value="' + esc(it.rate) + '" placeholder="Rate" aria-label="Item ' + (i + 1) + ' rate">' +
        '<span class="item-total" aria-label="Item ' + (i + 1) + ' amount">' + esc(fmtUnits(0, state.currency)) + '</span>' +
        '<button type="button" class="icon-btn danger item-remove" data-act="remove" aria-label="Remove item ' + (i + 1) + '">✕</button>' +
      '</div>';
    });
    wrap.innerHTML = html;
  }

  function setEditorFromState() {
    var d = state;
    el('docNumber').value = d.number;
    el('currency').value = d.currency;
    el('issueDate').value = d.issueDate;
    el('dueDate').value = d.dueDate;
    el('designSelect').value = d.design;
    el('paperSelect').value = d.paper;
    el('fromName').value = d.from.name;
    el('fromEmail').value = d.from.email;
    el('fromPhone').value = d.from.phone;
    el('fromAddress').value = d.from.address;
    el('fromTaxId').value = d.from.taxId;
    el('toName').value = d.to.name;
    el('toEmail').value = d.to.email;
    el('toAddress').value = d.to.address;
    el('discountType').value = d.discountType;
    el('discountValue').value = d.discountValue;
    el('taxRate').value = d.taxRate;
    el('shipping').value = d.shipping;
    el('amountPaid').value = d.amountPaid;
    el('notes').value = d.notes;
    el('payment').value = d.payment;
    el('termsNotes').value = d.terms;
    setSegUI(d.mode);
    renderLogo();
    renderItems();
  }

  function syncFromEditor() {
    state.design = DESIGNS.indexOf(el('designSelect').value) !== -1 ? el('designSelect').value : 'classic';
    state.paper = el('paperSelect').value === 'letter' ? 'letter' : 'a4';
    state.currency = CURRENCIES[el('currency').value] ? el('currency').value : 'USD';
    state.number = el('docNumber').value.trim();
    state.issueDate = el('issueDate').value;
    state.dueDate = el('dueDate').value;
    state.from = {
      name: el('fromName').value, email: el('fromEmail').value.trim(), phone: el('fromPhone').value.trim(),
      address: el('fromAddress').value, taxId: el('fromTaxId').value.trim()
    };
    state.to = { name: el('toName').value, email: el('toEmail').value.trim(), address: el('toAddress').value };
    state.discountType = el('discountType').value === 'flat' ? 'flat' : 'pct';
    state.discountValue = el('discountValue').value === '' ? 0 : num(el('discountValue').value, 0);
    state.taxRate = el('taxRate').value === '' ? 0 : num(el('taxRate').value, 0);
    state.shipping = el('shipping').value === '' ? 0 : num(el('shipping').value, 0);
    state.amountPaid = el('amountPaid').value === '' ? 0 : num(el('amountPaid').value, 0);
    state.notes = el('notes').value;
    state.payment = el('payment').value;
    state.terms = el('termsNotes').value;
    state.items = Array.prototype.map.call(document.querySelectorAll('#itemsList .item-row'), function (row) {
      var q = row.querySelector('.item-qty').value;
      var r = row.querySelector('.item-rate').value;
      return {
        desc: row.querySelector('.item-desc').value,
        qty: q === '' ? '' : num(q, 0),
        rate: r === '' ? '' : num(r, 0)
      };
    });
  }

  /* ======================================================================
   * Preview (the printable document sheet)
   * ==================================================================== */
  function sheetHTML(c) {
    var d = state;
    var isQ = d.mode === 'quote';
    var f = function (u) { return fmtUnits(u, d.currency); };
    var from = d.from, to = d.to;

    var fromLines = [];
    if (from.email) fromLines.push(from.email);
    if (from.phone) fromLines.push(from.phone);
    if (from.address) fromLines.push(from.address);
    if (from.taxId) fromLines.push('Tax ID: ' + from.taxId);
    var toLines = [];
    if (to.email) toLines.push(to.email);
    if (to.address) toLines.push(to.address);

    var rows = '';
    var anyItem = false;
    d.items.forEach(function (it, i) {
      if (str(it.desc).trim() !== '' || num(it.qty, 0) !== 0 || num(it.rate, 0) !== 0) anyItem = true;
      var descCell = str(it.desc).trim() !== '' ? esc(it.desc) : '<span class="cell-muted">Item ' + (i + 1) + '</span>';
      rows += '<tr>' +
        '<td class="desc">' + descCell + '</td>' +
        '<td class="num">' + esc(fmtQty(it.qty)) + '</td>' +
        '<td class="num">' + esc(f(Math.round(num(it.rate, 0) * c.u))) + '</td>' +
        '<td class="num">' + esc(f(c.lines[i] || 0)) + '</td>' +
      '</tr>';
    });
    if (!anyItem) rows = '<tr class="empty"><td colspan="4">No line items yet — add one in the editor.</td></tr>';

    var notes = '';
    if (str(d.notes).trim()) notes += '<div><h4>Notes</h4><p>' + esc(d.notes) + '</p></div>';
    if (str(d.payment).trim()) notes += '<div><h4>Payment details</h4><p>' + esc(d.payment) + '</p></div>';
    if (str(d.terms).trim()) notes += '<div><h4>Terms &amp; conditions</h4><p>' + esc(d.terms) + '</p></div>';

    var discountLabel = d.discountType === 'flat' ? 'Discount' : 'Discount (' + esc(fmtQty(d.discountValue)) + '%)';

    return '' +
      '<header class="doc-head">' +
        '<div class="doc-brand">' +
          (d.logo ? '<img class="doc-logo" alt="Business logo" src="' + esc(d.logo) + '">' : '') +
          '<div class="doc-brand-name">' + esc(from.name || 'Your business') + '</div>' +
          (!d.logo && fromLines.length ? '<div class="doc-brand-lines">' + esc(fromLines.join('\n')) + '</div>' : '') +
        '</div>' +
        '<div class="doc-title">' +
          '<div class="doc-kind">' + (isQ ? 'Quote' : 'Invoice') + '</div>' +
          (isQ ? '<div class="doc-sub">Estimate</div>' : '') +
          '<div class="doc-number">#' + esc(d.number || '—') + '</div>' +
        '</div>' +
      '</header>' +

      '<section class="doc-meta">' +
        '<div class="doc-from">' +
          '<h4>From</h4>' +
          '<div class="name">' + esc(from.name || 'Your business') + '</div>' +
          (fromLines.length ? '<div class="lines">' + esc(fromLines.join('\n')) + '</div>' : '') +
        '</div>' +
        '<div class="doc-to">' +
          '<h4>' + (isQ ? 'Prepared for' : 'Bill to') + '</h4>' +
          '<div class="name">' + esc(to.name || 'Client name') + '</div>' +
          (toLines.length ? '<div class="lines">' + esc(toLines.join('\n')) + '</div>' : '') +
        '</div>' +
        '<div class="doc-dates">' +
          '<div class="row"><span class="lbl">Issue date</span><span class="val">' + esc(fmtDate(d.issueDate)) + '</span></div>' +
          '<div class="row"><span class="lbl">' + (isQ ? 'Valid until' : 'Due date') + '</span><span class="val">' + esc(fmtDate(d.dueDate)) + '</span></div>' +
        '</div>' +
      '</section>' +

      '<table class="doc-items">' +
        '<thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Amount</th></tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table>' +

      '<section class="doc-bottom">' +
        '<div class="doc-notes">' + notes + '</div>' +
        '<div class="doc-totals">' +
          '<div class="row"><span>Subtotal</span><span class="v" id="tSubtotal">' + esc(f(c.subtotal)) + '</span></div>' +
          '<div class="row discount" id="rowDiscount"' + (c.discount ? '' : ' hidden') + '><span>' + discountLabel + '</span><span class="v" id="tDiscount">-' + esc(f(c.discount)) + '</span></div>' +
          '<div class="row" id="rowTax"' + (c.tax ? '' : ' hidden') + '><span>Tax (' + esc(fmtQty(c.taxRate)) + '%)</span><span class="v" id="tTax">' + esc(f(c.tax)) + '</span></div>' +
          '<div class="row" id="rowShipping"' + (c.shipping ? '' : ' hidden') + '><span>Shipping</span><span class="v" id="tShipping">' + esc(f(c.shipping)) + '</span></div>' +
          '<div class="row total"><span>Total</span><span class="v" id="tTotal">' + esc(f(c.total)) + '</span></div>' +
          '<div class="row" id="rowPaid"' + (c.paid ? '' : ' hidden') + '><span>Amount paid</span><span class="v" id="tPaid">-' + esc(f(c.paid)) + '</span></div>' +
          '<div class="row balance"><span>Balance due</span><span class="v" id="tBalance">' + esc(f(c.balance)) + '</span></div>' +
        '</div>' +
      '</section>' +

      '<footer class="doc-foot">' +
        '<span class="thanks">' + (isQ ? 'We look forward to working with you.' : 'Thank you for your business.') + '</span>' +
        '<span>Created with QuickBill</span>' +
      '</footer>';
  }

  function updatePageRule() {
    var rule = el('pageRule');
    if (rule) rule.textContent = '@page { size: ' + (state.paper === 'letter' ? 'letter' : 'A4') + '; margin: 0; }';
    var pill = el('paperPill');
    if (pill) pill.textContent = state.paper === 'letter' ? 'US Letter' : 'A4';
    document.body.setAttribute('data-paper', state.paper);
  }

  function fitPreview() {
    var stage = el('sheetStage'), sheet = el('docSheet');
    if (!stage || !sheet) return;
    var cs = window.getComputedStyle(stage);
    var padX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    var padY = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    var avail = Math.max(80, stage.clientWidth - padX - 2);
    var w = sheet.offsetWidth || 794;
    var h = sheet.offsetHeight || 1123;
    var pill = el('zoomPill');
    var btn = el('btnPreviewZoom');
    if (previewZoom === 'full') {
      sheet.style.transform = 'none';
      stage.classList.add('is-scroll');
      stage.style.height = Math.min(h + padY, Math.round(window.innerHeight * 0.72)) + 'px';
      if (pill) pill.textContent = '100%';
      if (btn) btn.textContent = 'Fit preview';
      return;
    }
    var scale = Math.min(1, avail / w);
    sheet.style.transform = 'scale(' + scale + ')';
    stage.classList.remove('is-scroll');
    stage.style.height = Math.ceil(h * scale + padY) + 'px';
    if (pill) pill.textContent = 'Fit ' + Math.round(scale * 100) + '%';
    if (btn) btn.textContent = 'Zoom 100%';
  }

  function renderPreview(c) {
    var sheet = el('docSheet');
    if (!sheet) return;
    sheet.setAttribute('data-design', state.design);
    sheet.setAttribute('data-mode', state.mode);
    sheet.innerHTML = sheetHTML(c);
    var imgs = sheet.querySelectorAll('img');
    Array.prototype.forEach.call(imgs, function (img) {
      if (!img.complete) img.addEventListener('load', fitPreview);
    });
    fitPreview();
  }

  function update() {
    if (!state) return;
    updatePageRule();
    var c = calc(state);
    var rows = document.querySelectorAll('#itemsList .item-row');
    Array.prototype.forEach.call(rows, function (row, i) {
      var t = row.querySelector('.item-total');
      if (t) t.textContent = fmtUnits(c.lines[i] || 0, state.currency);
    });
    var cnt = el('itemCount');
    if (cnt) cnt.textContent = state.items.length + (state.items.length === 1 ? ' item' : ' items');
    renderPreview(c);
    scheduleSave();
  }

  /* ======================================================================
   * History
   * ==================================================================== */
  function docHasContent(d) {
    if (d.to && (d.to.name || d.to.email || d.to.address)) return true;
    if (d.from && (d.from.name || d.from.email || d.from.phone || d.from.address || d.from.taxId)) return true;
    if (str(d.notes).trim() || str(d.payment).trim() || str(d.terms).trim()) return true;
    return (d.items || []).some(function (it) { return str(it.desc).trim() !== '' || num(it.rate, 0) !== 0; });
  }

  function renderHistory() {
    var list = el('historyList');
    if (!list) return;
    var empty = el('historyEmpty');
    if (!history.length) {
      list.innerHTML = '';
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    var html = '';
    history.forEach(function (h) {
      var doc = h.doc;
      var c = calc(doc);
      var who = doc.to.name || doc.from.name || '—';
      var when = h.savedAt ? kstDateOf(h.savedAt) : doc.issueDate;
      html += '<li>' +
        '<span class="h-main">' +
          '<span class="h-num">' + esc(doc.number || '(no number)') + '</span>' +
          '<span class="h-sub">' + (doc.mode === 'quote' ? 'Quote' : 'Invoice') + ' · ' + esc(who) + ' · ' + esc(fmtDate(when)) + '</span>' +
        '</span>' +
        '<span class="h-total">' + esc(fmtUnits(c.total, doc.currency)) + '</span>' +
        '<span class="h-actions">' +
          '<button type="button" class="btn small" data-history-load="' + esc(h.id) + '">Load</button>' +
          '<button type="button" class="icon-btn danger" data-history-del="' + esc(h.id) + '" aria-label="Delete saved ' + esc(doc.number || 'entry') + '">✕</button>' +
        '</span>' +
      '</li>';
    });
    list.innerHTML = html;
  }

  function archiveCurrent(force) {
    syncFromEditor();
    if (!force && !docHasContent(state)) return false;
    var entry = {
      id: 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      savedAt: new Date().toISOString(),
      doc: JSON.parse(JSON.stringify(state))
    };
    var idx = -1;
    if (state.number) {
      for (var i = 0; i < history.length; i++) {
        if (history[i].doc.number === state.number) { idx = i; break; }
      }
    }
    if (idx >= 0) history[idx] = entry; else history.unshift(entry);
    if (history.length > 30) history = history.slice(0, 30);
    var ok = saveHistory();
    renderHistory();
    return ok;
  }

  /* ======================================================================
   * Actions
   * ==================================================================== */
  function onFieldInput() {
    if (!state) return;
    syncFromEditor();
    update();
  }

  function setMode(mode) {
    syncFromEditor();
    state.mode = mode;
    if (/^(INV|QUO)-\d{4}-\d+$/.test(state.number)) state.number = nextNumber(mode, history, '');
    el('docNumber').value = state.number;
    setSegUI(mode);
    update();
    toast(mode === 'quote' ? 'Switched to Quote (estimate)' : 'Switched to Invoice');
  }

  function newDoc() {
    syncFromEditor();
    var mode = state.mode;
    var design = state.design, paper = state.paper, currency = state.currency;
    var oldNumber = state.number;
    var archived = archiveCurrent(false);
    var d = emptyDoc();
    d.mode = mode; d.design = design; d.paper = paper; d.currency = currency;
    d.number = nextNumber(mode, history, archived ? '' : oldNumber);
    d.issueDate = todayKST();
    d.dueDate = addDays(d.issueDate, mode === 'quote' ? 30 : 14);
    state = d;
    setEditorFromState();
    update();
    renderHistory();
    setStatus('');
    toast((mode === 'quote' ? 'New quote ' : 'New invoice ') + d.number + ' started');
    var first = document.querySelector('#itemsList .item-desc');
    if (first) first.focus();
  }

  function loadSample() {
    syncFromEditor();
    state = makeSample(state.mode, history, state.number);
    setEditorFromState();
    update();
    setStatus('Sample loaded — every field is editable.');
    toast('Sample loaded');
  }

  function loadTemplateFromQuery(slug) {
    var doc = docFromTemplate(slug, history);
    if (!doc) return false;
    state = doc;
    setStatus('Template loaded — edit the sample details and download your PDF.');
    return true;
  }

  function applyImported(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad backup');
    var docRaw = parsed.draft || ((Array.isArray(parsed.items) || parsed.from || parsed.to) ? parsed : null);
    if (!docRaw || typeof docRaw !== 'object') throw new Error('bad backup');
    var added = 0;
    if (Array.isArray(parsed.history)) {
      var keys = {};
      history.forEach(function (h) { keys[(h.doc.number || '') + '|' + (h.doc.issueDate || '')] = true; });
      parsed.history.forEach(function (h) {
        if (!h || !h.doc || typeof h.doc !== 'object') return;
        var doc = normalizeDoc(h.doc);
        var k = (doc.number || '') + '|' + (doc.issueDate || '');
        if (keys[k]) return;
        keys[k] = true;
        history.push({ id: str(h.id) || ('h' + Math.random().toString(36).slice(2, 8)), savedAt: str(h.savedAt) || new Date().toISOString(), doc: doc });
        added++;
      });
      if (history.length > 30) history = history.slice(0, 30);
      if (added) saveHistory();
    }
    state = normalizeDoc(docRaw);
    setEditorFromState();
    update();
    renderHistory();
    setStatus('Backup restored' + (added ? ' — ' + added + ' saved document' + (added > 1 ? 's' : '') + ' added to history.' : '.'));
    toast('Backup restored');
  }

  /* ======================================================================
   * Wiring
   * ==================================================================== */
  function initApp() {
    var app = el('qbApp');
    if (!app) return;
    var defaultMode = app.getAttribute('data-default-mode') === 'quote' ? 'quote' : 'invoice';

    history = loadHistory();
    state = null;

    var params = new URLSearchParams(window.location.search);
    var tpl = params.get('template');
    var fromTemplate = false;
    if (tpl && Object.prototype.hasOwnProperty.call(TEMPLATES, tpl)) {
      fromTemplate = loadTemplateFromQuery(tpl);
      if (fromTemplate) {
        try { window.history.replaceState(null, '', window.location.pathname); } catch (e) { /* ignore */ }
      }
    }
    if (!state) state = loadDraft();
    if (!state) state = makeSample(defaultMode, history, '');

    setEditorFromState();
    update();
    renderHistory();
    setSaveState('Saved locally ✓', false);

    /* mode switch */
    el('modeInvoice').addEventListener('click', function () { if (state.mode !== 'invoice') setMode('invoice'); });
    el('modeQuote').addEventListener('click', function () { if (state.mode !== 'quote') setMode('quote'); });

    /* every editor field */
    var editor = el('qbEditor');
    editor.addEventListener('input', function (e) {
      if (closestEl(e.target, '#itemsList')) return;
      onFieldInput();
    });
    editor.addEventListener('change', function (e) {
      if (closestEl(e.target, '#itemsList')) return;
      onFieldInput();
    });

    /* line items */
    var itemsWrap = el('itemsList');
    itemsWrap.addEventListener('input', function () { onFieldInput(); });
    itemsWrap.addEventListener('click', function (e) {
      var btn = closestEl(e.target, 'button[data-act]');
      if (!btn) return;
      var row = closestEl(btn, '.item-row');
      if (!row) return;
      var idx = parseInt(row.getAttribute('data-index'), 10);
      if (!(idx >= 0)) return;
      syncFromEditor();
      var act = btn.getAttribute('data-act');
      var focusIdx = idx;
      if (act === 'remove') {
        if (state.items.length <= 1) state.items = [{ desc: '', qty: 1, rate: 0 }];
        else state.items.splice(idx, 1);
        focusIdx = -1;
      } else if (act === 'up' && idx > 0) {
        var tmp = state.items[idx - 1];
        state.items[idx - 1] = state.items[idx];
        state.items[idx] = tmp;
        focusIdx = idx - 1;
      } else if (act === 'down' && idx < state.items.length - 1) {
        var tmp2 = state.items[idx + 1];
        state.items[idx + 1] = state.items[idx];
        state.items[idx] = tmp2;
        focusIdx = idx + 1;
      }
      renderItems();
      update();
      if (focusIdx >= 0) {
        var target = document.querySelector('#itemsList .item-row[data-index="' + focusIdx + '"] .item-desc');
        if (target) target.focus();
      }
    });

    el('addItem').addEventListener('click', function () {
      syncFromEditor();
      state.items.push({ desc: '', qty: 1, rate: 0 });
      renderItems();
      update();
      var rows = document.querySelectorAll('#itemsList .item-row');
      var lastRow = rows[rows.length - 1];
      if (lastRow) {
        var f = lastRow.querySelector('.item-desc');
        if (f) f.focus();
      }
    });

    /* logo (read locally with FileReader — never uploaded) */
    el('logoInput').addEventListener('change', function () {
      var inp = el('logoInput');
      var file = inp.files && inp.files[0];
      if (!file) return;
      if (!/^image\//i.test(file.type)) {
        setStatus('That file is not an image. Choose a PNG, JPG, GIF or SVG file.', 'error');
        inp.value = '';
        return;
      }
      if (file.size > 750 * 1024) {
        setStatus('That logo is larger than 750 KB. Please choose a smaller image so autosave keeps working.', 'error');
        inp.value = '';
        return;
      }
      var reader = new FileReader();
      reader.onload = function () {
        state.logo = str(reader.result);
        renderLogo();
        update();
        setStatus('Logo added — it is read in this browser and never uploaded.');
      };
      reader.onerror = function () { setStatus('Could not read that image file.', 'error'); };
      reader.readAsDataURL(file);
      inp.value = '';
    });
    el('btnLogoRemove').addEventListener('click', function () {
      syncFromEditor();
      state.logo = null;
      renderLogo();
      update();
      setStatus('');
    });

    /* toolbar */
    el('btnPrint').addEventListener('click', function () {
      syncFromEditor();
      update();
      window.print();
    });
    el('btnNew').addEventListener('click', newDoc);
    el('btnSave').addEventListener('click', function () {
      var ok = archiveCurrent(true);
      if (ok) {
        setStatus('Saved ' + (state.number || 'this document') + ' to history — it stays on this device.');
        toast('Saved to history');
      } else {
        setStatus('Could not save to history — browser storage may be full.', 'error');
      }
    });
    el('btnSample').addEventListener('click', loadSample);

    el('btnExport').addEventListener('click', function () {
      syncFromEditor();
      var payload = { app: 'QuickBill', version: 1, exportedAt: new Date().toISOString(), draft: state, history: history };
      var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'quickbill-backup-' + todayKST() + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      toast('JSON backup downloaded');
    });

    el('importFile').addEventListener('change', function () {
      var inp = el('importFile');
      var file = inp.files && inp.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          applyImported(JSON.parse(str(reader.result)));
        } catch (err) {
          setStatus('That file is not a valid QuickBill JSON backup. Nothing was changed.', 'error');
        }
        inp.value = '';
      };
      reader.onerror = function () { setStatus('Could not read that file.', 'error'); inp.value = ''; };
      reader.readAsText(file);
    });

    /* history list */
    el('historyList').addEventListener('click', function (e) {
      var loadBtn = closestEl(e.target, '[data-history-load]');
      if (loadBtn) {
        var id = loadBtn.getAttribute('data-history-load');
        var found = null;
        history.forEach(function (h) { if (h.id === id) found = h; });
        if (found) {
          syncFromEditor();
          state = normalizeDoc(JSON.parse(JSON.stringify(found.doc)));
          setEditorFromState();
          update();
          setStatus('Loaded ' + (state.number || 'saved document') + ' from history.');
          toast('Loaded ' + (state.number || 'saved document'));
          var top = app.getBoundingClientRect().top + window.pageYOffset - 70;
          window.scrollTo(0, Math.max(0, top));
        }
        return;
      }
      var delBtn = closestEl(e.target, '[data-history-del]');
      if (delBtn) {
        var did = delBtn.getAttribute('data-history-del');
        history = history.filter(function (h) { return h.id !== did; });
        saveHistory();
        renderHistory();
        toast('Removed from history');
      }
    });
    el('clearHistory').addEventListener('click', function () {
      if (!history.length) { toast('History is already empty'); return; }
      history = [];
      try { localStorage.removeItem(STORE.history); } catch (e) { /* ignore */ }
      renderHistory();
      toast('History cleared');
    });

    /* preview zoom */
    el('btnPreviewZoom').addEventListener('click', function () {
      previewZoom = previewZoom === 'fit' ? 'full' : 'fit';
      fitPreview();
    });
    var jump = el('btnJumpPreview');
    if (jump) {
      jump.addEventListener('click', function () {
        var stage = el('sheetStage');
        if (stage && stage.scrollIntoView) stage.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }

    /* keyboard: Ctrl/Cmd+S saves to history */
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        el('btnSave').click();
      }
    });

    window.addEventListener('resize', function () { fitPreview(); });
    window.addEventListener('beforeunload', function () { clearTimeout(saveTimer); saveDraft(); });
  }

  initSite();
  initApp();
})();
