/* ── State ───────────────────────────────────────────────────────── */
let allRows = [];       // full result set from API
let filteredRows = [];  // after table-search filter
let sortDir = {};       // col index → 'asc' | 'desc'

/* ── Entry point ─────────────────────────────────────────────────── */
async function startScrape() {
    const location = document.getElementById('location').value.trim();
    const keyword = document.getElementById('keyword').value.trim() || 'businesses';
    const maxResults = parseInt(document.getElementById('max_results').value) || 40;
    const filterOff = document.getElementById('filter_toggle').checked;

    if (!location) {
        showError('Please enter a city or location to search.');
        return;
    }

    // Reset UI
    hideError();
    hideResults();
    document.getElementById('empty-state').classList.add('hidden');
    document.getElementById('loading-state').classList.remove('hidden');
    showStatus('🌐 Launching headless browser and opening Google Maps…');
    setBtn(true);

    const statusMessages = [
        '🗺️ Searching listings for "' + keyword + '" in ' + location + '…',
        '📜 Scrolling results panel to load more businesses…',
        '🔍 Visiting each business profile to extract details…',
        '📞 Collecting phone numbers, ratings, and addresses…',
        '✅ Finalising and filtering results…',
    ];
    let msgIdx = 0;
    const ticker = setInterval(() => {
        if (msgIdx < statusMessages.length) {
            setStatusMsg(statusMessages[msgIdx++]);
        }
    }, 8000);

    try {
        const res = await fetch('/api/scrape', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                location,
                keyword,
                max_results: maxResults,
                filter_no_website: filterOff,
            }),
        });

        clearInterval(ticker);

        if (!res.ok) {
            const err = await res.json().catch(() => ({ error: 'Unknown server error' }));
            throw new Error(err.error || `HTTP ${res.status}`);
        }

        const data = await res.json();
        allRows = data.results || [];
        filteredRows = [...allRows];

        hideStatus();
        document.getElementById('loading-state').classList.add('hidden');
        renderStats(data.total_scraped, data.total_filtered, data.filter_applied);
        renderTable(filteredRows);

    } catch (e) {
        clearInterval(ticker);
        hideStatus();
        document.getElementById('loading-state').classList.add('hidden');
        showError('Scraping failed: ' + e.message);
    } finally {
        setBtn(false);
    }
}

/* ── Render stats cards ──────────────────────────────────────────── */
function renderStats(total, filtered, filterApplied) {
    const pct = total > 0 ? Math.round((filtered / total) * 100) : 0;
    document.getElementById('num-scraped').textContent = total;
    document.getElementById('num-filtered').textContent = filterApplied ? filtered : '—';
    document.getElementById('num-pct').textContent = filterApplied ? pct + '%' : '—';
    document.getElementById('stats-row').classList.remove('hidden');
}

/* ── Render table rows ───────────────────────────────────────────── */
function renderTable(rows) {
    const tbody = document.getElementById('results-body');
    const noResults = document.getElementById('no-results');
    const section = document.getElementById('results-section');

    section.classList.remove('hidden');
    document.getElementById('empty-state').classList.add('hidden');

    if (!rows.length) {
        tbody.innerHTML = '';
        noResults.classList.remove('hidden');
        return;
    }

    noResults.classList.add('hidden');

    // Staggered animation delay per row
    tbody.innerHTML = rows.map((b, i) => `
    <tr style="animation-delay:${Math.min(i * 40, 800)}ms">
      <td>${i + 1}</td>
      <td><strong>${esc(cleanUnicode(b.name))}</strong></td>
      <td>${b.category ? `<span class="badge-category">${esc(cleanUnicode(b.category))}</span>` : '<span style="opacity:.4">—</span>'}</td>
      <td>${cleanUnicode(b.address) ? esc(cleanUnicode(b.address)) : '<span style="opacity:.4">—</span>'}</td>
      <td>${b.phone ? `<span class="badge-phone">${esc(cleanUnicode(b.phone))}</span>` : '<span style="opacity:.4">—</span>'}</td>
      <td>${b.rating ? `<span class="badge-rating">⭐ ${esc(b.rating)}</span>` : '<span style="opacity:.4">—</span>'}</td>
      <td>${b.reviews ? esc(b.reviews.toLocaleString ? Number(b.reviews).toLocaleString() : b.reviews) : '<span style="opacity:.4">—</span>'}</td>
    </tr>
  `).join('');
}

/* ── Table-side filter ───────────────────────────────────────────── */
function filterTable() {
    const q = document.getElementById('table-search').value.toLowerCase();
    filteredRows = q
        ? allRows.filter(b =>
            [b.name, b.category, b.address, b.phone].some(v => (v || '').toLowerCase().includes(q))
        )
        : [...allRows];
    renderTable(filteredRows);
}

/* ── Column sort ─────────────────────────────────────────────────── */
const COL_KEYS = ['_idx', 'name', 'category', 'address', 'phone', 'rating', 'reviews'];

function sortTable(colIdx) {
    const key = COL_KEYS[colIdx];
    if (!key || key === '_idx') return;

    const dir = sortDir[colIdx] === 'asc' ? 'desc' : 'asc';
    sortDir = { [colIdx]: dir };

    filteredRows.sort((a, b) => {
        let va = (a[key] || '').toString().toLowerCase();
        let vb = (b[key] || '').toString().toLowerCase();
        // numeric sort for rating / reviews
        if (key === 'rating' || key === 'reviews') {
            va = parseFloat(va) || 0;
            vb = parseFloat(vb) || 0;
            return dir === 'asc' ? va - vb : vb - va;
        }
        return dir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
    });
    renderTable(filteredRows);
}

/* ── Clean invalid Unicode characters ───────────────────────────── */
function cleanUnicode(str) {
    if (!str) return '';
    // Remove private use area characters and other invalid symbols
    return str
        .replace(/[\uE000-\uF8FF]/g, '')  // Remove Private Use Area characters
        .replace(/[\uDC00-\uDFFF]/g, '')  // Remove surrogate pairs
        .replace(/[\uFFFD]/g, '')          // Remove replacement characters
        .replace(/[\x00-\x1F\x7F]/g, '')  // Remove control characters
        .replace(/\s+/g, ' ')              // Normalize whitespace
        .trim();
}

/* ── Export CSV ──────────────────────────────────────────────────── */
function exportCSV() {
    if (!filteredRows.length) return;

    const headers = ['Business Name', 'Category', 'Address', 'Phone', 'Rating', 'Reviews'];
    const rows = filteredRows.map(b => [
        cleanUnicode(b.name),
        cleanUnicode(b.category),
        cleanUnicode(b.address),
        cleanUnicode(b.phone),
        b.rating,
        b.reviews
    ].map(v => `"${(v || '').replace(/"/g, '""')}"`).join(','));

    const csv = [headers.join(','), ...rows].join('\n');
    // Add UTF-8 BOM for proper Excel encoding
    const BOM = '\uFEFF';
    const blob = new Blob([BOM + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), {
        href: url,
        download: `gmaps_results_${Date.now()}.csv`,
    });
    a.click();
    URL.revokeObjectURL(url);
}

/* ── UI helpers ──────────────────────────────────────────────────── */
function setBtn(loading) {
    const btn = document.getElementById('scrape-btn');
    btn.disabled = loading;
    document.getElementById('btn-text').classList.toggle('hidden', loading);
    document.getElementById('btn-spinner').classList.toggle('hidden', !loading);
}

function showStatus(msg) {
    setStatusMsg(msg);
    document.getElementById('status-banner').classList.remove('hidden');
}
function setStatusMsg(msg) {
    document.getElementById('status-msg').textContent = msg;
}
function hideStatus() {
    document.getElementById('status-banner').classList.add('hidden');
}

function showError(msg) {
    document.getElementById('error-msg').textContent = msg;
    document.getElementById('error-banner').classList.remove('hidden');
}
function hideError() {
    document.getElementById('error-banner').classList.add('hidden');
}

function hideResults() {
    document.getElementById('results-section').classList.add('hidden');
    document.getElementById('stats-row').classList.add('hidden');
    document.getElementById('loading-state').classList.add('hidden');
    document.getElementById('results-body').innerHTML = '';
    document.getElementById('empty-state').classList.remove('hidden');
}

function esc(str) {
    return (str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

/* ── Allow Enter key to trigger scan ────────────────────────────── */
['location', 'keyword', 'max_results'].forEach(id => {
    document.getElementById(id)?.addEventListener('keydown', e => {
        if (e.key === 'Enter') startScrape();
    });
});

/* ── Theme Toggle ─────────────────────────────────────────────────── */
function toggleTheme() {
    const html = document.documentElement;
    const currentTheme = html.getAttribute('data-theme');
    const newTheme = currentTheme === 'light' ? 'dark' : 'light';

    html.setAttribute('data-theme', newTheme);
    localStorage.setItem('theme', newTheme);
}

/* ── Initialize theme on page load ─────────────────────────────────── */
function initTheme() {
    const savedTheme = localStorage.getItem('theme');
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const theme = savedTheme || (prefersDark ? 'dark' : 'light');

    document.documentElement.setAttribute('data-theme', theme);
}

// Run theme initialization when DOM is ready
document.addEventListener('DOMContentLoaded', initTheme);

/* ── Visitor Tracking ────────────────────────────────────────────── */
function initVisitorTracking() {
    const VISITOR_KEY = 'maps_scraper_visited';
    const VISITOR_COUNT_KEY = 'maps_scraper_visitor_count';
    const hasVisited = localStorage.getItem(VISITOR_KEY);

    // Get current visitor count
    let visitorCount = parseInt(localStorage.getItem(VISITOR_COUNT_KEY)) || 0;

    // If new visitor, increment count
    if (!hasVisited) {
        visitorCount++;
        localStorage.setItem(VISITOR_COUNT_KEY, visitorCount.toString());
        localStorage.setItem(VISITOR_KEY, 'true');

        // Show welcome modal for new visitors
        setTimeout(() => {
            showWelcomeModal();
        }, 500);
    }

    // Update visitor count display
    document.getElementById('unique-visitors').textContent = visitorCount.toLocaleString();
}

/* ── Welcome Modal ────────────────────────────────────────────────── */
function showWelcomeModal() {
    const modal = document.getElementById('welcome-modal');
    if (modal) {
        modal.classList.remove('hidden');
    }
}

function closeModal() {
    const modal = document.getElementById('welcome-modal');
    if (modal) {
        modal.classList.add('hidden');
    }
}

// Run both theme and visitor tracking when DOM is ready
document.removeEventListener('DOMContentLoaded', initTheme);
document.addEventListener('DOMContentLoaded', () => {
    initTheme();
    initVisitorTracking();
});
