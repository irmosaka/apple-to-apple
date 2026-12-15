// ===================== Digikala Integration (via digikala-mcp) =====================
// Cache-bust: bump ?v= on script tags in HTML when this file changes.
const DIGIKALA_MCP = 'https://digikala-mcp.mmdju.workers.dev/mcp';

function extractDkpId(url) {
  if (!url) return null;
  const m = String(url).match(/dkp-(\d+)/i);
  if (m) return parseInt(m[1], 10);
  const n = String(url).trim().match(/^\d+$/);
  if (n) return parseInt(n[0], 10);
  return null;
}

function slugFromDigikalaUrl(url) {
  if (!url) return null;
  try {
    const m = String(url).match(/dkp-\d+\/([^/?#]+)/i);
    if (!m) return null;
    let s = decodeURIComponent(m[1]);
    s = s.replace(/[-_+]+/g, ' ').replace(/\s+/g, ' ').trim();
    return s || null;
  } catch (e) {
    return null;
  }
}

function isUpstreamBlock(msg) {
  const s = String(msg || '');
  return /HTTP\s*403|rejected the request|CDN keeps asking|temporarily not serving|bot|forbidden|۴۰۳|مسدود|rate-limited on their side/i.test(s);
}

function isRetryable(msg) {
  return isUpstreamBlock(msg) || /rate-limit|15-30|temporarily|429/i.test(String(msg || ''));
}

function friendlyDigikalaError(msg) {
  const s = String(msg || '');
  if (isUpstreamBlock(s) || /Digikala rejected|Rephrase or narrow/i.test(s)) {
    return 'دیجی‌کالا موقتاً جزئیات محصول را مسدود کرده. قیمت ممکن است از جستجو بیاید؛ مشخصات کامل را دستی وارد کنید یا چند دقیقه بعد دوباره بزنید.';
  }
  if (/429|rate/i.test(s)) {
    return 'محدودیت تعداد درخواست. ۲۰–۳۰ ثانیه صبر کنید و دوباره بزنید.';
  }
  return s || 'خطا در ارتباط با دیجی‌کالا';
}

async function mcpCall(toolName, args, retries) {
  if (retries == null) retries = 0;
  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(DIGIKALA_MCP, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'accept': 'application/json, text/event-stream'
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: toolName, arguments: args }
        })
      });

      if (res.status === 429) {
        if (attempt < retries) {
          await new Promise(r => setTimeout(r, 20000));
          continue;
        }
        throw new Error(friendlyDigikalaError('429'));
      }

      const text = await res.text();
      let payload = null;
      for (const line of text.split('\n')) {
        if (line.startsWith('data: ')) {
          try { payload = JSON.parse(line.slice(6)); } catch (_) {}
        }
      }
      if (!payload) {
        try { payload = JSON.parse(text); } catch (_) {}
      }
      if (!payload) throw new Error('پاسخ نامعتبر از سرویس دیجی‌کالا');
      if (payload.error) throw new Error(friendlyDigikalaError(payload.error.message || 'خطای MCP'));

      const content = payload.result && payload.result.content && payload.result.content[0]
        ? payload.result.content[0].text
        : null;

      if (payload.result && payload.result.isError) {
        const msg = content || 'خطا در دریافت داده';
        lastErr = new Error(friendlyDigikalaError(msg));
        if (isRetryable(msg) && attempt < retries) {
          await new Promise(r => setTimeout(r, 15000));
          continue;
        }
        throw lastErr;
      }

      if (!content) throw new Error('داده خالی برگشت');
      return JSON.parse(content);
    } catch (e) {
      lastErr = e;
      const m = e && e.message ? e.message : String(e);
      if (attempt < retries && isRetryable(m)) {
        await new Promise(r => setTimeout(r, 8000));
        continue;
      }
      if (e && e.message && /Digikala rejected|HTTP 403|Rephrase/i.test(e.message)) {
        throw new Error(friendlyDigikalaError(e.message));
      }
      throw e;
    }
  }
  throw lastErr || new Error('خطای ناشناخته MCP');
}

function priceFromChart(chart) {
  if (!chart) return null;
  if (chart.current_price_toman) return chart.current_price_toman;
  const variants = chart.variants || chart.series || [];
  let best = null;
  let bestDay = '';
  variants.forEach(function (v) {
    (v.points || []).forEach(function (pt) {
      const day = String(pt.day || pt.date || '');
      const price = pt.price_toman || pt.price;
      if (price && day >= bestDay) {
        bestDay = day;
        best = price;
      }
    });
    if (!(v.points || []).length && v.cheapest_in_window_toman && best == null) {
      best = v.cheapest_in_window_toman;
    }
  });
  return best;
}

function featuresFromTitle(title) {
  const features = {};
  if (!title) return features;
  const t = String(title);

  const inch = t.match(/(\d{2,3})\s*(?:اینچ|inch|")/i);
  if (inch) features['اندازه صفحه'] = inch[1] + ' اینچ';

  if (/کیو ال ای دی|QLED/i.test(t)) features['فناوری صفحه'] = 'QLED';
  else if (/اولد|OLED/i.test(t)) features['فناوری صفحه'] = 'OLED';
  else if (/مینی\s*لد|Mini\s*LED/i.test(t)) features['فناوری صفحه'] = 'Mini LED';
  else if (/ال ای دی|LED/i.test(t)) features['فناوری صفحه'] = 'LED';

  if (/هوشمند|Smart/i.test(t)) features['هوشمند'] = 'بله';
  if (/4K|فورکی|UHD/i.test(t)) features['رزولوشن'] = '4K UHD';
  else if (/8K/i.test(t)) features['رزولوشن'] = '8K';
  else if (/Full\s*HD|فول\s*اچ/i.test(t)) features['رزولوشن'] = 'Full HD';

  if (/بلوتوث|Bluetooth/i.test(t)) features['بلوتوث'] = 'دارد';
  if (/وای\s*فای|Wi-?Fi|WiFi/i.test(t)) features['وای‌فای'] = 'دارد';

  const modelMatch = t.match(/(?:مدل\s+)([A-Za-z0-9][A-Za-z0-9\-]{3,})/i)
    || t.match(/\b([A-Z]{1,4}\d{2,}[A-Z0-9]*)\b/);
  if (modelMatch) features['مدل'] = modelMatch[1];

  const brandHints = [
    ['سامسونگ', 'سامسونگ'], ['Samsung', 'سامسونگ'],
    ['ال جی', 'ال‌جی'], ['LG', 'ال‌جی'],
    ['اسنوا', 'اسنوا'], ['Snowa', 'اسنوا'],
    ['دوو', 'دوو'], ['Daewoo', 'دوو'],
    ['جی پلاس', 'جی‌پلاس'], ['GPlus', 'جی‌پلاس'], ['G Plus', 'جی‌پلاس'],
    ['ایکس ویژن', 'ایکس‌ویژن'], ['X.Vision', 'ایکس‌ویژن'],
    ['تی سی ال', 'تی‌سی‌ال'], ['TCL', 'تی‌سی‌ال']
  ];
  for (let i = 0; i < brandHints.length; i++) {
    if (t.indexOf(brandHints[i][0]) >= 0 || new RegExp(brandHints[i][0], 'i').test(t)) {
      features['برند (از عنوان)'] = brandHints[i][1];
      break;
    }
  }

  return features;
}

function featuresFromSearchItem(it) {
  const features = featuresFromTitle(it.title || '');
  if (it.rating_stars != null) {
    features['امتیاز'] = it.rating_count
      ? (it.rating_stars + ' از ۵ (' + it.rating_count + ' نظر)')
      : String(it.rating_stars);
  }
  if (it.seller) features['فروشنده'] = it.seller;
  if (it.in_stock != null) features['موجودی'] = it.in_stock ? 'موجود' : 'ناموجود';
  if (it.discount_percent) features['تخفیف'] = it.discount_percent + '٪';
  if (Array.isArray(it.badges) && it.badges.length) {
    features['برچسب'] = it.badges.join('، ');
  }
  return features;
}

function guessBrandFromTitle(title) {
  const f = featuresFromTitle(title);
  return f['برند (از عنوان)'] || '';
}

async function findProductViaSearch(id, hintName, url) {
  const queries = [];
  const slug = slugFromDigikalaUrl(url);
  if (slug) queries.push(slug);
  if (hintName && String(hintName).trim()) queries.push(String(hintName).trim().slice(0, 90));
  if (id) queries.push('dkp-' + id);

  const seen = {};
  const uniq = [];
  queries.forEach(function (q) {
    if (!q || seen[q]) return;
    seen[q] = true;
    uniq.push(q);
  });

  for (let q = 0; q < uniq.length; q++) {
    try {
      const data = await mcpCall('search_digikala', { query: uniq[q], limit: 20 }, 0);
      const items = (data && data.items) || [];
      if (!items.length) continue;

      let hit = null;
      if (id) {
        hit = items.find(function (it) { return Number(it.id) === Number(id); });
      }
      if (!hit && slug && items.length === 1 && items[0].price_toman) {
        hit = items[0];
      }
      if (!hit && slug) {
        const words = slug.split(/\s+/).filter(function (w) { return w.length > 2; });
        hit = items.find(function (it) {
          const t = (it.title || '');
          let score = 0;
          words.forEach(function (w) { if (t.indexOf(w) >= 0) score++; });
          return score >= Math.min(3, words.length) && it.price_toman;
        }) || null;
      }
      if (!hit && items[0] && items[0].price_toman && (slug || hintName)) {
        if (!id || Number(items[0].id) === Number(id)) hit = items[0];
      }

      if (hit && (hit.price_toman || hit.title)) {
        return {
          id: hit.id || id,
          price_toman: hit.price_toman || 0,
          title: hit.title || '',
          url: hit.url || (id ? ('https://www.digikala.com/product/dkp-' + id + '/') : ''),
          image: hit.image || '',
          brand: hit.brand || guessBrandFromTitle(hit.title || ''),
          features: featuresFromSearchItem(hit),
          source: 'search_digikala'
        };
      }
    } catch (e) {
      console.warn('search failed', uniq[q], e && e.message);
    }
  }
  return null;
}

function mapDigikalaToProduct(d, type) {
  type = type || 'competitor';
  const features = Object.assign({}, d.features || {});
  if (Array.isArray(d.specs)) {
    d.specs.forEach(function (group) {
      (group.attributes || []).forEach(function (attr) {
        if (attr.title && attr.value) features[attr.title] = attr.value;
      });
    });
  }
  if (d.warranty) features['گارانتی'] = d.warranty;
  if (d.rating_stars != null && !features['امتیاز']) {
    features['امتیاز'] = d.rating_count
      ? (d.rating_stars + ' از ۵ (' + d.rating_count + ' نظر)')
      : String(d.rating_stars);
  }
  if (d.seller && d.seller.name) features['فروشنده'] = d.seller.name;
  else if (typeof d.seller === 'string') features['فروشنده'] = d.seller;

  if (Object.keys(features).length < 2 && (d.title || d.name)) {
    Object.assign(features, featuresFromTitle(d.title || d.name));
  }

  return {
    id: 'dkp-' + (d.id || ''),
    name: d.title || d.name || '',
    brand: d.brand || guessBrandFromTitle(d.title || d.name || '') || '',
    category: d.category || '',
    price: d.price_toman || 0,
    image: d.image || '',
    type: type,
    digikalaUrl: d.url || (d.id ? ('https://www.digikala.com/product/dkp-' + d.id + '/') : ''),
    competitors: [],
    features: features
  };
}

async function fetchDigikalaPriceOnly(urlOrId, hintName) {
  const id = typeof urlOrId === 'number' ? urlOrId : extractDkpId(urlOrId);
  const url = typeof urlOrId === 'string' ? urlOrId : '';
  if (!id && !hintName && !slugFromDigikalaUrl(url)) {
    throw new Error('آیدی محصول (dkp-...) در لینک پیدا نشد');
  }

  let price = null;
  let source = null;

  if (id) {
    try {
      const chart = await mcpCall('product_price_chart', { id: id }, 0);
      price = priceFromChart(chart);
      if (price != null) source = 'product_price_chart';
    } catch (e) {
      console.warn('price_chart failed', e && e.message);
    }

    if (price == null) {
      try {
        const details = await mcpCall('product_details', {
          id: id, include_specs: false, include_comments: 0
        }, 0);
        if (details && details.price_toman) {
          price = details.price_toman;
          source = 'product_details';
        }
      } catch (e) {
        console.warn('product_details failed', e && e.message);
      }
    }
  }

  const fromSearch = await findProductViaSearch(id, hintName || slugFromDigikalaUrl(url), url);
  if (fromSearch) {
    return {
      id: fromSearch.id || id,
      price_toman: price != null ? price : fromSearch.price_toman,
      title: fromSearch.title,
      url: fromSearch.url,
      image: fromSearch.image,
      brand: fromSearch.brand,
      features: fromSearch.features || {},
      source: price != null ? (source + '+search') : fromSearch.source
    };
  }

  if (price != null) {
    return {
      id: id,
      price_toman: price,
      url: 'https://www.digikala.com/product/dkp-' + id + '/',
      features: featuresFromTitle(slugFromDigikalaUrl(url) || ''),
      source: source
    };
  }

  throw new Error(friendlyDigikalaError('HTTP 403'));
}

async function fetchDigikalaProduct(urlOrId, hintName) {
  const id = typeof urlOrId === 'number' ? urlOrId : extractDkpId(urlOrId);
  const url = typeof urlOrId === 'string' ? urlOrId : '';
  if (!id) throw new Error('آیدی محصول (dkp-...) در لینک پیدا نشد');

  const slug = slugFromDigikalaUrl(url) || '';
  const hint = hintName || slug;

  try {
    const details = await mcpCall('product_details', {
      id: id, include_specs: true, include_comments: 0
    }, 0);
    return {
      raw: details,
      product: mapDigikalaToProduct(details),
      source: 'product_details',
      partial: false
    };
  } catch (err) {
    console.warn('product_details blocked, enriching via search', err && err.message);
  }

  let searchInfo = null;
  try {
    searchInfo = await findProductViaSearch(id, hint, url);
  } catch (e) {
    console.warn(e);
  }

  let price = searchInfo && searchInfo.price_toman;
  if (price == null) {
    try {
      const chart = await mcpCall('product_price_chart', { id: id }, 0);
      price = priceFromChart(chart);
    } catch (e) {}
  }

  const title = (searchInfo && searchInfo.title) || slug || '';
  const features = Object.assign(
    {},
    featuresFromTitle(title),
    (searchInfo && searchInfo.features) || {}
  );

  if (!title && price == null) {
    throw new Error(friendlyDigikalaError('HTTP 403'));
  }

  const raw = {
    id: (searchInfo && searchInfo.id) || id,
    price_toman: price || 0,
    title: title,
    image: (searchInfo && searchInfo.image) || '',
    brand: (searchInfo && searchInfo.brand) || guessBrandFromTitle(title),
    url: (searchInfo && searchInfo.url) || ('https://www.digikala.com/product/dkp-' + id + '/'),
    features: features,
    _source: (searchInfo && searchInfo.source) || 'partial'
  };

  return {
    raw: raw,
    product: mapDigikalaToProduct(raw),
    source: raw._source,
    partial: true,
    notice: 'مشخصات فنی کامل موقتاً از دیجی‌کالا در دسترس نیست؛ نام، قیمت و ویژگی‌های استخراج‌شده از عنوان پر شد. بقیه را دستی کامل کنید.'
  };
}
