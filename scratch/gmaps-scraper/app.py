import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from flask import Flask, request, jsonify, send_from_directory
from flask_cors import CORS
from playwright.sync_api import sync_playwright

app = Flask(__name__, static_folder="static")
CORS(app)

# Number of detail pages to scrape in parallel.
# Increase for more speed, but too high may trigger Google rate-limits.
CONCURRENT_PAGES = 5


# ──────────────────────────────────────────────────────────────────────────────
# Helpers
# ──────────────────────────────────────────────────────────────────────────────

def safe_text(page, selector, timeout=3000):
    """Return innerText of the first matching element, or '' on failure."""
    try:
        el = page.wait_for_selector(selector, timeout=timeout)
        return el.inner_text().strip() if el else ""
    except Exception:
        return ""


def safe_attr(page, selector, attr, timeout=3000):
    """Return an attribute value of the first matching element, or '' on failure."""
    try:
        el = page.wait_for_selector(selector, timeout=timeout)
        return (el.get_attribute(attr) or "").strip() if el else ""
    except Exception:
        return ""


# ──────────────────────────────────────────────────────────────────────────────
# Detail page scraper (runs in a thread)
# ──────────────────────────────────────────────────────────────────────────────

def scrape_detail(href):
    """Each thread gets its own Playwright + browser — fully thread-safe."""
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--no-sandbox"])
        ctx = browser.new_context(
            viewport={"width": 1280, "height": 900},
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/122.0.0.0 Safari/537.36"
            ),
        )
        page = ctx.new_page()
        try:
            page.goto(href, wait_until="domcontentloaded", timeout=30000)

            # Smart wait instead of blind sleep
            try:
                page.wait_for_selector('h1.DUwDvf', timeout=6000)
            except Exception:
                try:
                    page.wait_for_selector('h1', timeout=3000)
                except Exception:
                    pass

            # ── Business Name ──
            name = safe_text(page, 'h1.DUwDvf', timeout=4000)
            if not name:
                name = safe_text(page, 'h1', timeout=2000)

            # ── Category ──
            category = safe_text(page, 'button.DkEaL', timeout=2000)

            # ── Info buttons (address, phone) ──
            address = phone = website = rating = reviews = ""

            info_buttons = page.query_selector_all('button[data-item-id]')
            for btn in info_buttons:
                item_id = btn.get_attribute("data-item-id") or ""
                text = btn.inner_text().strip()
                if "address" in item_id.lower():
                    address = text
                elif "phone:tel" in item_id.lower():
                    phone = text

            # ── Website ──
            website_el = page.query_selector('a[data-item-id="authority"]')
            if website_el:
                website = (website_el.get_attribute("href") or "").strip()
            else:
                website_btn = page.query_selector('a[aria-label*="website" i]')
                if website_btn:
                    website = (website_btn.get_attribute("href") or "").strip()

            # ── Rating ──
            rating_el = page.query_selector('div.F7nice span[aria-hidden="true"]')
            if rating_el:
                rating = rating_el.inner_text().strip()

            # ── Review count ──
            reviews_el = page.query_selector('div.F7nice span[aria-label*="review" i]')
            if reviews_el:
                raw = reviews_el.get_attribute("aria-label") or reviews_el.inner_text()
                nums = re.findall(r'[\d,]+', raw)
                reviews = nums[0].replace(",", "") if nums else ""

            if name:
                return {
                    "name": name,
                    "category": category,
                    "address": address,
                    "phone": phone,
                    "website": website,
                    "rating": rating,
                    "reviews": reviews,
                }
            return None

        except Exception as e:
            print(f"[WARN] Skipping listing – {e}")
            return None
        finally:
            browser.close()


# ──────────────────────────────────────────────────────────────────────────────
# Core scraper
# ──────────────────────────────────────────────────────────────────────────────

def scrape_google_maps(location: str, keyword: str = "businesses", max_results: int = 60):
    results = []
    search_query = f"{keyword} in {location}"

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, args=["--no-sandbox"])
        context = browser.new_context(
            viewport={"width": 1280, "height": 900},
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/122.0.0.0 Safari/537.36"
            ),
        )
        page = context.new_page()

        try:
            # ── Open Google Maps search ──
            url = f"https://www.google.com/maps/search/{search_query.replace(' ', '+')}"
            page.goto(url, wait_until="domcontentloaded", timeout=60000)

            # Smart wait: wait for the results feed instead of blind sleep
            try:
                page.wait_for_selector('div[role="feed"]', timeout=12000)
            except Exception:
                pass

            # ── Scroll the results panel to load more listings ──
            panel_selector = 'div[role="feed"]'
            try:
                panel = page.wait_for_selector(panel_selector, timeout=10000)
            except Exception:
                panel = None

            if panel:
                prev_count = 0
                no_change_streak = 0
                while True:
                    listings = page.query_selector_all('a[href*="/maps/place/"]')
                    current_count = len(listings)
                    if current_count >= max_results:
                        break
                    if current_count == prev_count:
                        no_change_streak += 1
                        if no_change_streak >= 4:
                            break
                    else:
                        no_change_streak = 0
                    prev_count = current_count
                    panel.evaluate("el => el.scrollBy(0, 1500)")
                    time.sleep(0.7)  # Reduced from 1.5s

            # ── Collect deduplicated listing links ──
            all_links = page.query_selector_all('a[href*="/maps/place/"]')
            hrefs = []
            seen = set()
            for el in all_links:
                href = el.get_attribute("href") or ""
                if href and href not in seen:
                    seen.add(href)
                    hrefs.append(href)

            hrefs = hrefs[:max_results]
            page.close()  # Free the search page — no longer needed

            print(f"[INFO] Collected {len(hrefs)} listings. Scraping with {CONCURRENT_PAGES} parallel workers…")

            # ── Scrape detail pages IN PARALLEL (each thread owns its browser) ──
            with ThreadPoolExecutor(max_workers=CONCURRENT_PAGES) as executor:
                futures = {
                    executor.submit(scrape_detail, href): href
                    for href in hrefs
                }
                for future in as_completed(futures):
                    result = future.result()
                    if result:
                        results.append(result)

        except Exception as e:
            print(f"[ERROR] Scraping failed: {e}")
        finally:
            try:
                browser.close()
            except Exception:
                pass

    return results


# ──────────────────────────────────────────────────────────────────────────────
# Flask routes
# ──────────────────────────────────────────────────────────────────────────────

@app.route("/")
def index():
    return send_from_directory("static", "index.html")


@app.route("/api/scrape", methods=["POST"])
def scrape():
    data = request.get_json(force=True)
    location = (data.get("location") or "").strip()
    keyword = (data.get("keyword") or "businesses").strip()
    max_results = int(data.get("max_results") or 40)
    filter_no_website = bool(data.get("filter_no_website", True))

    if not location:
        return jsonify({"error": "Location is required"}), 400

    max_results = min(max(max_results, 5), 100)

    try:
        all_businesses = scrape_google_maps(location, keyword, max_results)
    except Exception as e:
        return jsonify({"error": str(e)}), 500

    if filter_no_website:
        filtered = [b for b in all_businesses if not b["website"]]
    else:
        filtered = all_businesses

    return jsonify(
        {
            "total_scraped": len(all_businesses),
            "total_filtered": len(filtered),
            "filter_applied": filter_no_website,
            "results": filtered,
        }
    )


if __name__ == "__main__":
    app.run(debug=True, port=5000)
